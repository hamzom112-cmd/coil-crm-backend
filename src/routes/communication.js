const express = require('express');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

// GET /api/communication?customer_id=
router.get('/', async (req, res, next) => {
  try {
    const { customer_id } = req.query;
    if (!customer_id) return res.status(400).json({ error: 'customer_id is required' });

    const { rows } = await pool.query(
      'SELECT * FROM communication_log WHERE customer_id = $1 AND deleted_at IS NULL ORDER BY timestamp DESC',
      [customer_id]
    );
    res.json({ communications: rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/communication
// Body: { id, customer_id, type: 'whatsapp'|'call'|'sms'|'visit'|'other', direction, notes }
// Accepts an optional client-supplied `id` so entries logged offline (every
// WhatsApp/Call tap logs one immediately, online or not) keep a stable
// identity through sync.
router.post('/', async (req, res, next) => {
  try {
    const { id, customer_id, type, direction, notes, timestamp } = req.body;
    if (!customer_id || !type) return res.status(400).json({ error: 'customer_id and type are required' });

    const { rows } = await pool.query(
      `INSERT INTO communication_log (id, customer_id, type, direction, notes, timestamp)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, COALESCE($4, 'outbound'), $5, COALESCE($6, now()))
       ON CONFLICT (id) DO NOTHING
       RETURNING *`,
      [id || null, customer_id, type, direction, notes || null, timestamp || null]
    );
    // ON CONFLICT DO NOTHING returns no row on a repeat sync push — that's
    // fine, it just means this entry already made it to the server.
    res.status(201).json({ communication: rows[0] || null });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/communication/:id  (soft delete)
router.delete('/:id', async (req, res, next) => {
  try {
    const { rowCount } = await pool.query(
      'UPDATE communication_log SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL',
      [req.params.id]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Log entry not found' });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

module.exports = router;
