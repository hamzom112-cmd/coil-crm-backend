const express = require('express');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

// GET /api/dashboard  — server-side source of truth for KPIs, used by the
// sync engine to reconcile after a pull. The mobile app computes its own
// dashboard from local SQLite for instant, offline-capable display, then
// this stays available for cross-device checks or a future web dashboard.
router.get('/', async (req, res, next) => {
  try {
    const [totalCustomers, totalRevenue, salesByType, topCustomer, recent] = await Promise.all([
      pool.query('SELECT COUNT(*) FROM customers WHERE deleted_at IS NULL'),
      pool.query('SELECT COALESCE(SUM(total), 0) AS revenue FROM purchases WHERE deleted_at IS NULL'),
      pool.query(`
        SELECT product_type, COALESCE(SUM(total), 0) AS revenue, COUNT(*) AS orders
        FROM purchases WHERE deleted_at IS NULL GROUP BY product_type
      `),
      pool.query(`
        SELECT c.id, c.name, c.phone, COALESCE(SUM(p.total), 0) AS total_spent
        FROM customers c JOIN purchases p ON p.customer_id = c.id
        WHERE c.deleted_at IS NULL AND p.deleted_at IS NULL
        GROUP BY c.id ORDER BY total_spent DESC LIMIT 1
      `),
      pool.query(`
        SELECT c.id AS customer_id, c.name, c.phone, c.tags,
          p.product_type, p.total, p.purchase_date
        FROM purchases p JOIN customers c ON c.id = p.customer_id
        WHERE c.deleted_at IS NULL AND p.deleted_at IS NULL
        ORDER BY p.created_at DESC LIMIT 10
      `),
    ]);

    res.json({
      total_customers: Number(totalCustomers.rows[0].count),
      total_revenue: Number(totalRevenue.rows[0].revenue),
      sales_by_product_type: salesByType.rows,
      top_customer: topCustomer.rows[0] || null,
      recent_purchases: recent.rows,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
