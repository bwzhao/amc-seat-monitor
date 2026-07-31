const { Router } = require('express');
const amcClient = require('../amc/client');
const { analyzeSeats, analyzeAndScore } = require('../amc/seat-analyzer');

const router = Router();

router.get('/theatres', async (req, res) => {
  try {
    const theatres = await amcClient.getTheatres(req.query.q || '');
    res.json(theatres);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/movies', async (req, res) => {
  try {
    const movies = await amcClient.getMovies(req.query.theatre);
    res.json(movies);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/showtimes', async (req, res) => {
  try {
    // The API strategy identifies a theatre/movie by numeric id; the scraper
    // needs the URL slug. Clients may send both — pick what this mode can use.
    const scraping = amcClient.getMode() === 'scrape';
    const theatre = scraping
      ? req.query.theatreSlug || req.query.theatre
      : req.query.theatre || req.query.theatreSlug;
    const movie = scraping
      ? req.query.movieSlug || req.query.movie
      : req.query.movie || req.query.movieSlug;

    const showtimes = await amcClient.getShowtimes(theatre, movie, req.query.date);
    res.json(showtimes);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// A seat map that parsed zero seats means the page never rendered (rate limit,
// bot gate, or markup change) — report that instead of a misleading "0 seats
// available", which is indistinguishable from a genuinely sold-out show.
const SCRAPE_FAILED = 'Seat map unavailable (blocked or rate limited)';

router.get('/seats', async (req, res) => {
  try {
    const layout = await amcClient.getSeatLayout(
      req.query.theatreId,
      req.query.showtimeId,
      req.query.amcShowtimeId
    );
    if (!layout.seats || layout.seats.length === 0) {
      return res.status(503).json({ error: SCRAPE_FAILED });
    }
    const result = analyzeSeats(layout.seats, {
      centerBias: parseFloat(req.query.centerBias) || 0.33,
      skipFrontRows: parseInt(req.query.skipFrontRows) || 0,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Lightweight seat score endpoint (no grid, just score + top 5)
router.get('/seats/score', async (req, res) => {
  try {
    const layout = await amcClient.getSeatLayout(
      req.query.theatreId,
      req.query.showtimeId,
      req.query.amcShowtimeId
    );
    if (!layout.seats || layout.seats.length === 0) {
      return res.status(503).json({ error: SCRAPE_FAILED });
    }
    const result = analyzeAndScore(layout.seats, {
      centerBias: parseFloat(req.query.centerBias) || 0.33,
      skipFrontRows: parseInt(req.query.skipFrontRows) || 0,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
