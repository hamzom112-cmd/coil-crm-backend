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
      'SELECT l.* FROM communication_log l JOIN customers c ON c.id=l.customer_id WHERE l.customer_id=$1 AND c.owner_id=$2 ORDER BY l.timestamp DESC',
      [customer_id,req.user.id]
    );
    res.json({ communications: rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/communication
// Body: { customer_id, type: 'whatsapp'|'call'|'sms'|'visit'|'other', direction, notes }
// The mobile app calls this right after opening a wa.me or tel: link, so
// every tap gets logged even though the actual call/chat happens outside the app.
router.post('/', async (req, res, next) => {
  try {
    const { customer_id, type, direction, notes, timestamp } = req.body;
    if (!customer_id || !type) return res.status(400).json({ error: 'customer_id and type are required' });

    const ownerCheck=await pool.query('SELECT id FROM customers WHERE id=$1 AND owner_id=$2',[customer_id,req.user.id]);
    if(!ownerCheck.rowCount)return res.status(404).json({error:'Customer not found in your workspace'});
    const { rows } = await pool.query(
      `INSERT INTO communication_log (customer_id, type, direction, notes, timestamp)
       VALUES ($1, $2, COALESCE($3, 'outbound'), $4, COALESCE($5, now()))
       RETURNING *`,
      [customer_id, type, direction, notes || null, timestamp || null]
    );
    res.status(201).json({ communication: rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/communication/:id
router.delete('/:id', async (req, res, next) => {
  try {
    const { rowCount } = await pool.query('DELETE FROM communication_log l USING customers c WHERE l.id=$1 AND c.id=l.customer_id AND c.owner_id=$2',[req.params.id,req.user.id]);
    if (rowCount === 0) return res.status(404).json({ error: 'Log entry not found' });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

module.exports = router;
