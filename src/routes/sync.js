const express = require('express');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

// GET /api/sync/pull?since=<ISO timestamp>
//
// Returns every customer/purchase/communication/segment changed (created,
// edited, or soft-deleted) since `since`. The mobile app calls this after
// pushing its own local changes, then upserts everything returned into its
// local SQLite tables (a `deleted_at` present means "delete this locally
// too"). Pass an empty/absent `since` for a first-time full sync.
//
// `server_time` in the response is the cursor the app should store and send
// as `since` on the *next* pull — using the server's own clock instead of
// the phone's avoids missing changes due to clock drift between devices.
router.get('/pull', async (req, res, next) => {
  try {
    const since = req.query.since || '1970-01-01T00:00:00.000Z';

    // Capture the server's clock before running any queries, so a change
    // that lands in the database mid-request is never lost — it'll simply
    // show up again (harmlessly) on the next pull instead of being skipped.
    const serverTimeRes = await pool.query('SELECT now() AS now');
    const server_time = serverTimeRes.rows[0].now;

    const [customers, purchases, communications, segments, products] = await Promise.all([
      pool.query('SELECT * FROM customers WHERE updated_at > $1 OR deleted_at > $1', [since]),
      pool.query('SELECT * FROM purchases WHERE updated_at > $1 OR deleted_at > $1', [since]),
      pool.query('SELECT * FROM communication_log WHERE updated_at > $1 OR deleted_at > $1', [since]),
      pool.query('SELECT * FROM segments WHERE updated_at > $1 OR deleted_at > $1', [since]),
      pool.query('SELECT * FROM products WHERE updated_at > $1 OR deleted_at > $1', [since]),
    ]);

    res.json({
      server_time,
      customers: customers.rows,
      purchases: purchases.rows,
      communications: communications.rows,
      segments: segments.rows,
      products: products.rows,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
