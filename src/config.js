require('dotenv').config();

module.exports = {
  port: parseInt(process.env.PORT, 10) || 3000,
  amcApiKey: process.env.AMC_API_KEY || '',
  pushplusToken: process.env.PUSHPLUS_TOKEN || '',
  serverchanKey: process.env.SERVERCHAN_KEY || '',
  barkKey: process.env.BARK_KEY || '',
  barkServer: process.env.BARK_SERVER || 'https://api.day.app',
  notifyEmail: process.env.NOTIFY_EMAIL || '',
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: parseInt(process.env.SMTP_PORT, 10) || 587,
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',
  dbPath: require('path').join(__dirname, '..', 'data', 'amc.sqlite'),

  // Default view: the app lands straight on this theatre/movie/format instead of
  // the theatre picker. Any of these can be overridden per-request with query
  // params (?theatreId=…&movieId=…&format=…), or changed via env vars.
  // format accepts 'imax70', 'premium', 'all', or an exact format string.
  defaultTheatreId: process.env.DEFAULT_THEATRE_ID || '2116',
  defaultTheatreSlug: process.env.DEFAULT_THEATRE_SLUG || 'amc-lincoln-square-13',
  defaultTheatreName: process.env.DEFAULT_THEATRE_NAME || 'AMC Lincoln Square 13',
  defaultMovieId: process.env.DEFAULT_MOVIE_ID || '76238',
  defaultMovieSlug: process.env.DEFAULT_MOVIE_SLUG || 'the-odyssey-76238',
  defaultMovieTitle: process.env.DEFAULT_MOVIE_TITLE || 'The Odyssey',
  defaultFormatFilter: process.env.DEFAULT_FORMAT_FILTER || 'imax70',
};
