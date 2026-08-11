const express = require('express');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

// GET /api/dashboard  — everything the Home tab's KPI cards need in one call.
router.get('/', async (req, res, next) => {
  try {
    const [totalCustomers, totalRevenue, salesByType, topCustomer, recent] = await Promise.all([
      pool.query('SELECT COUNT(*) FROM customers WHERE owner_id = $1',[req.user.id]),
      pool.query('SELECT COALESCE(SUM(p.total), 0) AS revenue FROM purchases p JOIN customers c ON c.id=p.customer_id WHERE c.owner_id=$1',[req.user.id]),
      pool.query(`
        SELECT p.product_type, COALESCE(SUM(p.total), 0) AS revenue, COUNT(*) AS orders
        FROM purchases p JOIN customers c ON c.id=p.customer_id WHERE c.owner_id=$1 GROUP BY p.product_type
      `,[req.user.id]),
      pool.query(`
        SELECT c.id, c.name, c.phone, COALESCE(SUM(p.total), 0) AS total_spent
        FROM customers c JOIN purchases p ON p.customer_id = c.id WHERE c.owner_id=$1
        GROUP BY c.id ORDER BY total_spent DESC LIMIT 1
      `,[req.user.id]),
      pool.query(`
        SELECT c.id AS customer_id, c.name, c.phone, c.tags,
          p.product_type, p.total, p.purchase_date
        FROM purchases p JOIN customers c ON c.id = p.customer_id WHERE c.owner_id=$1
        ORDER BY p.created_at DESC LIMIT 10
      `,[req.user.id]),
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
