// Catches errors thrown/passed via next(err) in any route and returns
// a consistent JSON shape instead of leaking stack traces to the client.
function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  console.error(err);

  if (err.code === '23505') {
    // Postgres unique violation (e.g. duplicate phone number)
    return res.status(409).json({ error: 'A record with that value already exists (duplicate).' });
  }
  if (err.code === '23503') {
    return res.status(400).json({ error: 'Referenced record does not exist.' });
  }
  if (err.code === '22P02') {
    return res.status(400).json({ error: 'Invalid input format.' });
  }

  const status = err.status || 500;
  res.status(status).json({ error: err.message || 'Internal server error' });
}

module.exports = errorHandler;
