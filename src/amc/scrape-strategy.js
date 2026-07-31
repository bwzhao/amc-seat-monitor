const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
puppeteer.use(StealthPlugin());

const BASE = 'https://www.amctheatres.com';

let browser = null;

// Optional outbound proxy. AMC gates datacenter IPs (e.g. Railway) behind a
// Queue-it "Global Safety Net" bot wall, so from those hosts the seat map never
// loads. Point PROXY_SERVER (or HTTPS_PROXY/HTTP_PROXY) at a residential proxy
// to appear as a normal visitor. Accepts host:port or user:pass@host:port.
function parseProxy() {
  const raw =
    process.env.PROXY_SERVER ||
    process.env.HTTPS_PROXY ||
    process.env.HTTP_PROXY ||
    '';
  if (!raw) return null;
  try {
    const u = new URL(raw.includes('://') ? raw : `http://${raw}`);
    return {
      server: `${u.protocol}//${u.host}`,
      username: u.username ? decodeURIComponent(u.username) : '',
      password: u.password ? decodeURIComponent(u.password) : '',
    };
  } catch {
    return { server: raw, username: '', password: '' };
  }
}

const proxyConfig = parseProxy();

async function getBrowser() {
  if (!browser || !browser.connected) {
    const opts = {
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    };
    // Use system Chromium in Docker (set via PUPPETEER_EXECUTABLE_PATH)
    if (process.env.PUPPETEER_EXECUTABLE_PATH) {
      opts.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
    }
    if (proxyConfig) {
      opts.args.push(`--proxy-server=${proxyConfig.server}`);
      console.log('Puppeteer using proxy server:', proxyConfig.server);
    }
    browser = await puppeteer.launch(opts);
  }
  return browser;
}

async function withPage(fn) {
  const b = await getBrowser();
  const page = await b.newPage();
  try {
    if (proxyConfig && proxyConfig.username) {
      await page.authenticate({
        username: proxyConfig.username,
        password: proxyConfig.password,
      });
    }
    await page.setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
    );
    return await fn(page);
  } finally {
    await page.close();
  }
}

async function getTheatres(query) {
  return withPage(async (page) => {
    await page.goto(`${BASE}/movie-theatres`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForSelector('input[placeholder*="Search by City"]', { timeout: 10000 });

    const input = await page.$('input[placeholder*="Search by City"]');
    await input.click();
    await input.type(query, { delay: 60 });
    await page.keyboard.press('Enter');
    await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 3000));

    return page.evaluate(() => {
      const results = [];
      document.querySelectorAll('a[href*="/movie-theatres/"]').forEach((a) => {
        const href = a.getAttribute('href') || '';
        const name = a.textContent.trim();
        const slug = href.split('/').pop();
        if (
          name.length > 5 && name.length < 80 &&
          slug.startsWith('amc-') &&
          !results.find((r) => r.slug === slug)
        ) {
          // Extract market from URL: /movie-theatres/{market}/{slug}
          const parts = href.replace('/movie-theatres/', '').split('/');
          const market = parts.length > 1 ? parts[0] : '';
          results.push({ id: slug, name, slug, market, address: '', city: '', state: '', zipCode: '' });
        }
      });
      return results;
    });
  });
}

async function getMovies(theatreSlug) {
  return withPage(async (page) => {
    // theatreSlug might be just the slug or market/slug
    const path = theatreSlug.includes('/') ? theatreSlug : `new-york-city/${theatreSlug}`;
    await page.goto(`${BASE}/movie-theatres/${path}/showtimes`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await new Promise((r) => setTimeout(r, 5000));

    return page.evaluate(() => {
      const movies = [];
      document.querySelectorAll('a[href*="/movies/"]').forEach((a) => {
        const href = a.getAttribute('href') || '';
        const img = a.querySelector('img');
        const title = img
          ? img.getAttribute('alt') || ''
          : a.textContent.trim();
        const slug = href.replace(/.*\/movies\//, '').replace(/\/.*/, '');
        if (title && title.length > 2 && slug && !movies.find((m) => m.slug === slug)) {
          movies.push({
            id: slug,
            title,
            slug,
            rating: '',
            runtime: '',
            posterUrl: img ? img.getAttribute('src') || '' : '',
          });
        }
      });
      return movies;
    });
  });
}

async function getShowtimes(theatreSlug, movieSlug, date) {
  return withPage(async (page) => {
    const path = theatreSlug.includes('/') ? theatreSlug : `new-york-city/${theatreSlug}`;
    // AMC's showtimes page picks the day from a ?date=YYYY-MM-DD query param
    // (the date control is a <select>, so clicking a "tab" never worked).
    const baseDate = /^\d{4}-\d{2}-\d{2}$/.test(date || '')
      ? date
      : new Date().toISOString().slice(0, 10);
    await page.goto(
      `${BASE}/movie-theatres/${path}/showtimes?date=${baseDate}`,
      { waitUntil: 'domcontentloaded', timeout: 30000 }
    );
    await new Promise((r) => setTimeout(r, 5000));

    return page.evaluate(({ targetMovie, baseDate }) => {
      const movieMap = {};

      // Parse a bare "4:05pm" out of anchor text that may carry trailing noise
      // like "4:05pm 20% OFF, Almost Full", and return "HH:MM" in 24h form.
      const parseTime = (text) => {
        const m = text.match(/(\d{1,2}):(\d{2})\s*([ap]m)/i);
        if (!m) return null;
        let h = parseInt(m[1], 10) % 12;
        if (/pm/i.test(m[3])) h += 12;
        return `${String(h).padStart(2, '0')}:${m[2]}`;
      };

      // AMC groups showtimes by premium format: an <li> holding a heading
      // ("IMAX 70MM : EXTRAORDINARY AWAITS"), a <ul> of attribute badges, and a
      // separate <ul> of the times. Find that group <li> — the nearest ancestor
      // <li> having some descendant <ul> that actually holds showtime links.
      // (Note: el.querySelector('ul a') would match at every level, because a
      // selector with an ancestor combinator is matched against the whole
      // document and only then filtered to descendants.)
      const groupText = (a) => {
        let el = a.parentElement;
        while (el) {
          if (
            el.tagName === 'LI' &&
            [...el.querySelectorAll('ul')].some((ul) =>
              ul.querySelector('a[href*="/showtimes/"]')
            )
          ) {
            return (el.innerText || el.textContent || '').replace(/\s+/g, ' ');
          }
          el = el.parentElement;
        }
        return '';
      };

      // Attribute labels AMC prints on the group, mirroring the API's names so
      // both data sources look the same to the UI.
      const KNOWN_ATTRS = [
        'IMAX 70MM', 'IMAX with Laser at AMC', 'IMAX at AMC', '70mm',
        'Dolby Cinema at AMC', 'PRIME at AMC', 'RealD 3D', 'Laser at AMC',
        'XL at AMC', 'AMC Artisan Films', 'AMC Club Rockers',
        'Reserved Seating', 'Open Caption', 'Closed Caption',
      ];

      // Same precedence as the API strategy so format strings match in both modes
      const deriveFormat = (t) => {
        const isIMAX = /imax/i.test(t);
        const is70mm = /70\s*mm/i.test(t);
        const isDolby = /dolby/i.test(t);
        const isPRIME = /prime at amc/i.test(t);
        const isLaser = /laser at amc/i.test(t);
        const is3D = /reald 3d/i.test(t);
        let f = '';
        if (isIMAX && is70mm) f = 'IMAX 70mm';
        else if (isIMAX) f = 'IMAX';
        else if (isDolby) f = 'Dolby Cinema';
        else if (isPRIME) f = 'PRIME';
        else if (is70mm) f = '70mm';
        else if (isLaser) f = 'Laser';
        if (is3D && !/3D/i.test(f)) f = f ? f + ' 3D' : 'RealD 3D';
        return f;
      };

      // Walk each showtime link and find its parent movie
      document.querySelectorAll('a[href*="/showtimes/"]').forEach((a) => {
        const rawText = a.textContent.trim();
        const href = a.getAttribute('href') || '';
        const id = href.split('/').pop();
        const hhmm = parseTime(rawText);
        if (!hhmm) return;

        // Build a parseable local datetime (no TZ suffix, like the AMC API's
        // showDateTimeLocal), e.g. "2026-07-25T16:05:00". Both the showtimes
        // list and the monitor's stored datetime rely on this being valid.
        const localDateTime = `${baseDate}T${hhmm}:00`;

        // Premium format for this showtime, read off its format group
        const gText = groupText(a);
        const format = deriveFormat(gText);
        const attributes = KNOWN_ATTRS.filter((label) =>
          new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(gText)
        );

        // Walk up the DOM to find the containing movie section
        let el = a;
        let movieTitle = '';
        let movieId = '';
        for (let i = 0; i < 15 && el; i++) {
          el = el.parentElement;
          if (!el) break;
          const mLink = el.querySelector('a[href*="/movies/"]');
          if (mLink) {
            const img = mLink.querySelector('img');
            movieTitle = img ? (img.getAttribute('alt') || mLink.textContent.trim()) : mLink.textContent.trim();
            movieId = (mLink.getAttribute('href') || '').replace(/.*\/movies\//, '').replace(/\/.*/, '');
            break;
          }
        }
        if (!movieTitle) return;

        // Filter by movie if specified. Callers may pass an AMC numeric movie id
        // ("76238"), a slug ("the-odyssey-76238"), or a title fragment, but the
        // page only exposes the slug — accept any of those forms.
        if (targetMovie) {
          const t = targetMovie.toLowerCase();
          const slug = (movieId || '').toLowerCase();
          const slugId = (slug.match(/-(\d+)$/) || [])[1] || '';
          const title = movieTitle.toLowerCase();
          const titleMatch =
            title.includes(t) || title.includes(t.replace(/-\d+$/, '').replace(/-/g, ' '));
          if (slug !== t && slugId !== t && !titleMatch) return;
        }

        const key = movieId || movieTitle;
        if (!movieMap[key]) movieMap[key] = [];
        // Some layouts render each showtime twice (e.g. mobile + desktop
        // variants), so skip a showtime id we've already recorded.
        if (movieMap[key].some((s) => s.id === id)) return;
        movieMap[key].push({
          id,
          performanceNumber: id,
          dateTime: localDateTime,
          displayTime: localDateTime,
          format,
          attributes,
          url: href,
          isSoldOut: a.classList.contains('sold-out') || a.closest('.sold-out') !== null,
          movieTitle,
          movieId,
        });
      });

      // Flatten all movies' showtimes
      return Object.values(movieMap).flat();
    }, { targetMovie: movieSlug || '', baseDate });
  });
}

async function getSeatLayout(theatreId, showtimeId) {
  return withPage(async (page) => {
    // Navigate to the seat page — the showtimeId here should be the AMC website showtime ID
    const url = `${BASE}/showtimes/${showtimeId}/seats`;
    console.log('Puppeteer loading seat map:', url);
    await page.goto(url, {
      waitUntil: 'networkidle2',
      timeout: 60000,
    }).catch((e) => console.log('Seat page nav:', e.message));

    // AMC bounces requests through a Queue-it "Global Safety Net" bot gate
    // (queue.amctheatres.com, then back with a ?queueittoken=...). A real
    // browser completes the token/cookie handshake and returns to the seat
    // page; datacenter IPs (Railway) tend to get stranded on the gate. If we
    // landed on the gate, give it a moment and re-request the seat URL once now
    // that the queue cookie is set.
    if (/queue\.amctheatres\.com|[?&]queueittoken=/.test(page.url())) {
      console.warn(
        'AMC bot gate hit (Queue-it Global Safety Net):',
        page.url().slice(0, 120)
      );
      await new Promise((r) => setTimeout(r, 4000));
      await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 })
        .catch((e) => console.log('Seat page retry nav:', e.message));
    }

    // Wait for the seat labels to render (React hydration)
    try {
      await page.waitForSelector('label input', { timeout: 20000 });
      console.log('Seat labels found');
    } catch {
      // Check why nothing rendered
      const pageState = await page.evaluate(() => {
        const text = document.body.innerText;
        if (/queue|waiting room|you are now in line|safety net/i.test(text) ||
            location.hostname.includes('queue.'))
          return 'GATED: AMC bot gate / waiting room — this IP is being throttled. ' +
            'Set PROXY_SERVER to a residential proxy. url=' + location.href.slice(0, 120);
        if (text.includes('rate limited') || text.includes('been blocked'))
          return 'BLOCKED: ' + text.substring(0, 200);
        if (text.includes('off script') || text.includes('Error'))
          return 'ERROR: ' + text.substring(0, 200);
        return 'NO_SEATS: labels=' + document.querySelectorAll('label').length + ' body=' + text.substring(0, 150);
      });
      console.log('Seat page state:', pageState);
    }
    await new Promise((r) => setTimeout(r, 2000));

    const data = await page.evaluate(() => {
      const labels = document.querySelectorAll('label[class*="mx-1"]');
      const seats = [];

      labels.forEach((label) => {
        const input = label.querySelector('input');
        // AMC now puts the descriptive aria-label on the <input> (e.g.
        // "Occupied AMC Club Rocker A22", "Wheelchair Space B5"). Keep the
        // <label>'s own aria-label as a fallback for older markup.
        const aria = (
          (input && input.getAttribute('aria-label')) ||
          label.getAttribute('aria-label') ||
          ''
        ).trim();
        const ariaLower = aria.toLowerCase();

        // Seat id ("A22") is the trailing token of the aria-label; fall back to
        // the input's name/id when there's no aria-label.
        let seatId = '';
        const idMatch = aria.match(/([A-Z]{1,2})(\d+)\s*$/);
        if (idMatch) seatId = idMatch[0].trim();
        else seatId = (input ? input.name || input.id || '' : '').trim();
        const parsed = seatId.match(/^([A-Z]{1,2})(\d+)$/);
        if (!parsed) return; // spacer / not a real seat
        const row = parsed[1];
        const column = parseInt(parsed[2], 10);

        // Availability: a seat is taken when AMC prefixes the aria-label with
        // "Occupied" and/or renders it with cursor-not-allowed. (Available
        // seats are gold #DFC66B + cursor-pointer; taken ones are grey #4D4337
        // + cursor-not-allowed.) Treat a seat as available unless it is
        // explicitly marked taken, so a change to any single signal can't
        // silently zero out the whole map.
        const occupied =
          /^occupied\b/.test(ariaLower) ||
          label.className.includes('cursor-not-allowed');
        const available = !occupied;

        // Seat type: read it from the aria-label text, which is authoritative
        // across auditoriums (unlike SVG path counts, which vary by seat icon).
        // Only fall back to counting SVG paths when there's no aria-label at all.
        let type = 'Standard';
        if (ariaLower.includes('companion')) type = 'Companion';
        else if (ariaLower.includes('wheelchair')) type = 'Wheelchair';
        else if (!aria) {
          const paths = label.querySelectorAll('svg path').length;
          if (paths >= 4) type = 'Wheelchair';
          else if (paths === 3) type = 'Companion';
        }

        seats.push({
          row,
          column,
          seatName: `${row}${column}`,
          available,
          shouldDisplay: true,
          type,
        });
      });

      return seats;
    });

    console.log(
      `Parsed ${data.length} seats, ${data.filter((s) => s.available).length} available`
    );

    return { seats: data, auditorium: null };
  });
}

// Clean up on exit
process.on('exit', () => { if (browser) browser.close().catch(() => {}); });
process.on('SIGINT', () => { if (browser) browser.close().catch(() => {}); process.exit(); });

module.exports = { getTheatres, getMovies, getShowtimes, getSeatLayout };
