const express = require('express');
const multer = require('multer');
const { parse } = require('csv-parse/sync');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

router.use(requireAuth);

// GET /api/customers?search=&tag=&page=&pageSize=
// Lists customers with optional text search and tag/segment filter.
router.get('/', async (req, res, next) => {
  try {
    const { search, tag, page = 1, pageSize = 30 } = req.query;
    const conditions = ['c.owner_id = $1'];
    const params = [req.user.id];

    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(name ILIKE $${params.length} OR phone ILIKE $${params.length} OR email ILIKE $${params.length})`);
    }
    if (tag) {
      params.push(tag);
      conditions.push(`$${params.length} = ANY(tags)`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.min(Number(pageSize) || 30, 100);
    const offset = (Math.max(Number(page), 1) - 1) * limit;

    params.push(limit, offset);
    const listSql = `
      SELECT c.*,
        (SELECT COUNT(*) FROM purchases p WHERE p.customer_id = c.id) AS purchase_count,
        (SELECT COALESCE(SUM(total), 0) FROM purchases p WHERE p.customer_id = c.id) AS total_spent,
        (SELECT MAX(purchase_date) FROM purchases p WHERE p.customer_id = c.id) AS last_purchase_date
      FROM customers c
      ${where}
      ORDER BY c.created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `;
    const { rows } = await pool.query(listSql, params);

    const countSql = `SELECT COUNT(*) FROM customers c ${where}`;
    const countRes = await pool.query(countSql, params.slice(0, params.length - 2));

    res.json({
      customers: rows,
      total: Number(countRes.rows[0].count),
      page: Number(page),
      pageSize: limit,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/customers/:id  (with purchase + communication history)
router.get('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const customerRes = await pool.query('SELECT * FROM customers WHERE id = $1 AND owner_id = $2', [id, req.user.id]);
    if (customerRes.rowCount === 0) return res.status(404).json({ error: 'Customer not found' });

    const purchasesRes = await pool.query(
      'SELECT * FROM purchases WHERE customer_id = $1 ORDER BY purchase_date DESC, created_at DESC',
      [id]
    );
    const commsRes = await pool.query(
      'SELECT * FROM communication_log WHERE customer_id = $1 ORDER BY timestamp DESC',
      [id]
    );

    res.json({
      customer: customerRes.rows[0],
      purchases: purchasesRes.rows,
      communications: commsRes.rows,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/customers
router.post('/', async (req, res, next) => {
  try {
    const { name, phone, email, address, tags } = req.body;
    if (!name || !phone) return res.status(400).json({ error: 'name and phone are required' });

    const { rows } = await pool.query(
      `INSERT INTO customers (owner_id, name, phone, email, address, tags, company, location, customer_class, buyer_type, products, preferred_gauge, preferred_colour, reorder_days, payment_behaviour, project_stage, next_follow_up, relationship_notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
      [req.user.id,name,phone,email||null,address||null,tags||[],req.body.company||null,req.body.location||null,req.body.customer_class||'retail',req.body.buyer_type||null,req.body.products||null,req.body.preferred_gauge||null,req.body.preferred_colour||null,Number(req.body.reorder_days)||30,req.body.payment_behaviour||'not assessed',req.body.project_stage||null,req.body.next_follow_up||null,req.body.relationship_notes||null]
    );
    res.status(201).json({ customer: rows[0] });
  } catch (err) {
    next(err);
  }
});

// PUT /api/customers/:id
router.put('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, phone, email, address, tags } = req.body;
    const { rows } = await pool.query(
      `UPDATE customers SET
        name = COALESCE($1, name),
        phone = COALESCE($2, phone),
        email = $3,
        address = $4,
        tags = COALESCE($5, tags),
        company = COALESCE($6, company), location = COALESCE($7, location),
        customer_class = COALESCE($8, customer_class), buyer_type = COALESCE($9, buyer_type),
        products = COALESCE($10, products), preferred_gauge = COALESCE($11, preferred_gauge),
        preferred_colour = COALESCE($12, preferred_colour), reorder_days = COALESCE($13, reorder_days),
        payment_behaviour = COALESCE($14, payment_behaviour), project_stage = COALESCE($15, project_stage),
        next_follow_up = COALESCE($16, next_follow_up), relationship_notes = COALESCE($17, relationship_notes), updated_at = now()
       WHERE id = $18 AND owner_id = $19 RETURNING *`,
      [name,phone,email,address,tags,req.body.company,req.body.location,req.body.customer_class,req.body.buyer_type,req.body.products,req.body.preferred_gauge,req.body.preferred_colour,req.body.reorder_days,req.body.payment_behaviour,req.body.project_stage,req.body.next_follow_up,req.body.relationship_notes,id,req.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
    res.json({ customer: rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/customers/:id
router.delete('/:id', async (req, res, next) => {
  try {
    const { rowCount } = await pool.query('DELETE FROM customers WHERE id = $1 AND owner_id = $2', [req.params.id,req.user.id]);
    if (rowCount === 0) return res.status(404).json({ error: 'Customer not found' });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// POST /api/customers/bulk-delete  { ids: [...] }  (used by multi-select "Select All")
router.post('/bulk-delete', async (req, res, next) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'ids array required' });
    }
    const { rowCount } = await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[]) AND owner_id = $2', [ids,req.user.id]);
    res.json({ deleted: rowCount });
  } catch (err) {
    next(err);
  }
});

// POST /api/customers/bulk-tag  { ids: [...], tag: 'wholesale' }
// Manual tag override applied to many customers at once.
router.post('/bulk-tag', async (req, res, next) => {
  try {
    const { ids, tag } = req.body;
    if (!Array.isArray(ids) || ids.length === 0 || !tag) {
      return res.status(400).json({ error: 'ids array and tag are required' });
    }
    await pool.query(
      `UPDATE customers SET tags = array(SELECT DISTINCT unnest(tags || $1::text[])), updated_at = now()
       WHERE id = ANY($2::uuid[]) AND owner_id = $3`,
      [[tag],ids,req.user.id]
    );
    res.json({ tagged: ids.length });
  } catch (err) {
    next(err);
  }
});

// POST /api/customers/import-contacts
// Body: { contacts: [{ name, phone, email }] }  — sent from expo-contacts on device.
// Upserts by phone number (unique key) so re-importing is safe.
router.post('/import-contacts', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { contacts, customer_class = 'retail' } = req.body;
    if (!Array.isArray(contacts)) return res.status(400).json({ error: 'contacts array required' });

    await client.query('BEGIN');
    let imported = 0;
    let skipped = 0;
    for (const c of contacts) {
      if (!c.phone || !c.name) { skipped++; continue; }
      const result = await client.query(
        `INSERT INTO customers (owner_id, name, phone, email, customer_class, tags, segment, next_follow_up)
         VALUES ($1,$2,$3,$4,$5,$6,$7,CURRENT_DATE + 7)
         ON CONFLICT (owner_id, phone) DO NOTHING
         RETURNING id`,
        [req.user.id,c.name,c.phone,c.email||null,customer_class,[customer_class],customer_class==='wholesale'?'coil wholesale':'retail / stone-coated']
      );
      if (result.rowCount > 0) imported++; else skipped++;
    }
    await client.query('COMMIT');
    res.json({ imported, skipped, total: contacts.length });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

// POST /api/customers/import-csv  (multipart/form-data, field name "file")
// CSV columns expected: name,phone,email,address,tags
// tags column may be a "|"-separated list, e.g. wholesale|coil
router.post('/import-csv', upload.single('file'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    if (!req.file) return res.status(400).json({ error: 'CSV file is required (field name "file")' });

    const records = parse(req.file.buffer, { columns: true, skip_empty_lines: true, trim: true });

    await client.query('BEGIN');
    let imported = 0;
    let skipped = 0;
    for (const row of records) {
      if (!row.name || !row.phone) { skipped++; continue; }
      const tags = row.tags ? row.tags.split('|').map((t) => t.trim()).filter(Boolean) : [];
      const result = await client.query(
        `INSERT INTO customers (owner_id, name, phone, email, address, tags)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (owner_id, phone) DO UPDATE SET
           name = EXCLUDED.name, email = EXCLUDED.email, address = EXCLUDED.address,
           tags = EXCLUDED.tags, updated_at = now()
         RETURNING id`,
        [req.user.id,row.name,row.phone,row.email||null,row.address||null,tags]
      );
      if (result.rowCount > 0) imported++;
    }
    await client.query('COMMIT');
    res.json({ imported, skipped, total: records.length });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

module.exports = router;
