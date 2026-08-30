const express = require('express');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const { evaluateAllCustomers, evaluateCustomer } = require('../services/segmentEngine');

const router = express.Router();
router.use(requireAuth);

// GET /api/segments  (with customer counts)
router.get('/', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT s.*, COUNT(cs.customer_id) AS customer_count
      FROM segments s
      LEFT JOIN customer_segments cs ON cs.segment_id = s.id
      WHERE s.deleted_at IS NULL
      GROUP BY s.id ORDER BY s.created_at ASC
    `);
    res.json({ segments: rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/segments  { id, name, rule_json }
// Accepts an optional client-supplied id, same reasoning as customers/purchases.
router.post('/', async (req, res, next) => {
  try {
    const { id, name, rule_json } = req.body;
    if (!name || !rule_json) return res.status(400).json({ error: 'name and rule_json are required' });

    const { rows } = await pool.query(
      `INSERT INTO segments (id, name, rule_json)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, rule_json = EXCLUDED.rule_json, deleted_at = NULL
       RETURNING *`,
      [id || null, name, rule_json]
    );
    await evaluateAllCustomers();
    res.status(201).json({ segment: rows[0] });
  } catch (err) {
    next(err);
  }
});

// PUT /api/segments/:id  (edit rule; re-evaluates all customers)
router.put('/:id', async (req, res, next) => {
  try {
    const { name, rule_json } = req.body;
    const { rows } = await pool.query(
      'UPDATE segments SET name = COALESCE($1, name), rule_json = COALESCE($2, rule_json) WHERE id = $3 AND deleted_at IS NULL RETURNING *',
      [name, rule_json, req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Segment not found' });
    await evaluateAllCustomers();
    res.json({ segment: rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/segments/:id  (soft delete, non-system only)
router.delete('/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT is_system FROM segments WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Segment not found' });
    if (rows[0].is_system) return res.status(400).json({ error: 'Cannot delete a system segment' });

    await pool.query('UPDATE segments SET deleted_at = now() WHERE id = $1', [req.params.id]);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// POST /api/segments/reevaluate  (manual "run now" trigger, mirrors the cron job)
router.post('/reevaluate', async (req, res, next) => {
  try {
    const count = await evaluateAllCustomers();
    res.json({ evaluated: count });
  } catch (err) {
    next(err);
  }
});

// POST /api/segments/manual-tag  { customer_id, tag }
// Manual override — adds a tag directly to a customer regardless of rules.
router.post('/manual-tag', async (req, res, next) => {
  try {
    const { customer_id, tag } = req.body;
    if (!customer_id || !tag) return res.status(400).json({ error: 'customer_id and tag are required' });

    await pool.query(
      `UPDATE customers SET tags = array(SELECT DISTINCT unnest(tags || $1::text[])), updated_at = now()
       WHERE id = $2`,
      [[tag], customer_id]
    );
    const { rows } = await pool.query('SELECT * FROM customers WHERE id = $1', [customer_id]);
    res.json({ customer: rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/segments/manual-tag  { customer_id, tag }  — remove a tag
router.delete('/manual-tag', async (req, res, next) => {
  try {
    const { customer_id, tag } = req.body;
    await pool.query(
      `UPDATE customers SET tags = array_remove(tags, $1), updated_at = now() WHERE id = $2`,
      [tag, customer_id]
    );
    const { rows } = await pool.query('SELECT * FROM customers WHERE id = $1', [customer_id]);
    res.json({ customer: rows[0] });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
