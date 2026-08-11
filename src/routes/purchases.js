const express = require('express');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const { evaluateCustomer } = require('../services/segmentEngine');

const router = express.Router();
router.use(requireAuth);

const VALID_PRODUCT_TYPES = ['coil', 'retail', 'stonecoated'];

// GET /api/purchases?customer_id=&product_type=&from=&to=
router.get('/', async (req, res, next) => {
  try {
    const { customer_id, product_type, from, to } = req.query;
    const conditions = ['c.owner_id = $1'];
    const params = [req.user.id];

    if (customer_id) { params.push(customer_id); conditions.push(`customer_id = $${params.length}`); }
    if (product_type) { params.push(product_type); conditions.push(`product_type = $${params.length}`); }
    if (from) { params.push(from); conditions.push(`purchase_date >= $${params.length}`); }
    if (to) { params.push(to); conditions.push(`purchase_date <= $${params.length}`); }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await pool.query(
      `SELECT p.*, c.name AS customer_name, c.phone AS customer_phone
       FROM purchases p JOIN customers c ON c.id = p.customer_id
       ${where} ORDER BY purchase_date DESC, p.created_at DESC LIMIT 200`,
      params
    );
    res.json({ purchases: rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/purchases
// Body: { customer_id, product_type, quantity, unit_price, purchase_date, notes }
// total is computed server-side (quantity * unit_price) so the client can't
// send an inconsistent value. After insert, segmentation is re-evaluated
// immediately for this customer (the cron job is a periodic safety net).
router.post('/', async (req, res, next) => {
  try {
    const { customer_id, product_type, quantity, unit_price, purchase_date, notes } = req.body;

    if (!customer_id || !product_type || !quantity || unit_price == null) {
      return res.status(400).json({ error: 'customer_id, product_type, quantity, unit_price are required' });
    }
    if (!VALID_PRODUCT_TYPES.includes(product_type)) {
      return res.status(400).json({ error: `product_type must be one of ${VALID_PRODUCT_TYPES.join(', ')}` });
    }

    const ownerCheck=await pool.query('SELECT id FROM customers WHERE id=$1 AND owner_id=$2',[customer_id,req.user.id]);
    if(!ownerCheck.rowCount)return res.status(404).json({error:'Customer not found in your workspace'});
    const total = Number(quantity) * Number(unit_price);

    const { rows } = await pool.query(
      `INSERT INTO purchases (customer_id, product_type, quantity, unit_price, total, purchase_date, notes)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6, CURRENT_DATE), $7)
       RETURNING *`,
      [customer_id, product_type, quantity, unit_price, total, purchase_date || null, notes || null]
    );

    // Re-evaluate this customer's segments right away.
    await evaluateCustomer(customer_id);

    res.status(201).json({ purchase: rows[0] });
  } catch (err) {
    next(err);
  }
});

// PUT /api/purchases/:id
router.put('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { product_type, quantity, unit_price, purchase_date, notes } = req.body;

    const existing = await pool.query('SELECT p.* FROM purchases p JOIN customers c ON c.id=p.customer_id WHERE p.id=$1 AND c.owner_id=$2',[id,req.user.id]);
    if (existing.rowCount === 0) return res.status(404).json({ error: 'Purchase not found' });

    const qty = quantity != null ? Number(quantity) : Number(existing.rows[0].quantity);
    const price = unit_price != null ? Number(unit_price) : Number(existing.rows[0].unit_price);
    const total = qty * price;

    const { rows } = await pool.query(
      `UPDATE purchases SET
        product_type = COALESCE($1, product_type),
        quantity = $2, unit_price = $3, total = $4,
        purchase_date = COALESCE($5, purchase_date),
        notes = COALESCE($6, notes)
       WHERE id = $7 RETURNING *`,
      [product_type, qty, price, total, purchase_date, notes, id]
    );

    await evaluateCustomer(rows[0].customer_id);
    res.json({ purchase: rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/purchases/:id
router.delete('/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query('DELETE FROM purchases p USING customers c WHERE p.id=$1 AND c.id=p.customer_id AND c.owner_id=$2 RETURNING p.customer_id',[req.params.id,req.user.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Purchase not found' });
    await evaluateCustomer(rows[0].customer_id);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

module.exports = router;
