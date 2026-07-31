const { Router } = require('express');
const config = require('../config');
const router = Router();

// Values the showtimes view falls back to when no query params are given
const showtimeDefaults = {
  defaultTheatreId: config.defaultTheatreId,
  defaultTheatreSlug: config.defaultTheatreSlug,
  defaultTheatreName: config.defaultTheatreName,
  defaultMovieId: config.defaultMovieId,
  defaultMovieSlug: config.defaultMovieSlug,
  defaultMovieTitle: config.defaultMovieTitle,
  defaultFormatFilter: config.defaultFormatFilter,
};

// Landing page is the default showtimes view (theatre/movie/format from config).
// The theatre picker is still available at /browse.
router.get('/', (req, res) => res.redirect('/showtimes'));
router.get('/browse', (req, res) => res.render('home', { title: 'Browse' }));
router.get('/theatres', (req, res) => res.render('theatres', { title: 'Theatres', query: req.query.q || '' }));
router.get('/movies', (req, res) => res.render('movies', { title: 'Movies' }));
router.get('/showtimes', (req, res) =>
  res.render('showtimes', { title: 'Showtimes', ...showtimeDefaults })
);
router.get('/monitor/new', (req, res) => res.render('monitor-new', { title: 'New Monitor' }));
router.get('/dashboard', (req, res) => res.render('dashboard', { title: 'Dashboard' }));

module.exports = router;
