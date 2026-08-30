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
// Only used for cross-device lookups now — the mobile app's main list reads
// its local SQLite copy. Soft-deleted rows are always excluded.
router.get('/', async (req, res, next) => {
  try {
    const { search, tag, page = 1, pageSize = 30 } = req.query;
    const conditions = ['c.deleted_at IS NULL'];
    const params = [];

    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(name ILIKE $${params.length} OR phone ILIKE $${params.length} OR email ILIKE $${params.length})`);
    }
    if (tag) {
      params.push(tag);
      conditions.push(`$${params.length} = ANY(tags)`);
    }

    const where = `WHERE ${conditions.join(' AND ')}`;
    const limit = Math.min(Number(pageSize) || 30, 100);
    const offset = (Math.max(Number(page), 1) - 1) * limit;

    params.push(limit, offset);
    const listSql = `
      SELECT c.*,
        (SELECT COUNT(*) FROM purchases p WHERE p.customer_id = c.id AND p.deleted_at IS NULL) AS purchase_count,
        (SELECT COALESCE(SUM(total), 0) FROM purchases p WHERE p.customer_id = c.id AND p.deleted_at IS NULL) AS total_spent,
        (SELECT MAX(purchase_date) FROM purchases p WHERE p.customer_id = c.id AND p.deleted_at IS NULL) AS last_purchase_date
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
    const customerRes = await pool.query('SELECT * FROM customers WHERE id = $1 AND deleted_at IS NULL', [id]);
    if (customerRes.rowCount === 0) return res.status(404).json({ error: 'Customer not found' });

    const purchasesRes = await pool.query(
      'SELECT * FROM purchases WHERE customer_id = $1 AND deleted_at IS NULL ORDER BY purchase_date DESC, created_at DESC',
      [id]
    );
    const commsRes = await pool.query(
      'SELECT * FROM communication_log WHERE customer_id = $1 AND deleted_at IS NULL ORDER BY timestamp DESC',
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
// Accepts an optional client-supplied `id` (a UUID generated on the phone
// when the record was created offline). This is what lets a customer
// created with no signal keep the exact same ID forever — no remapping
// once it syncs. If a record with that id already exists (e.g. the app
// retried a push after a flaky connection), this upserts rather than
// erroring, so sync retries are always safe to repeat.
router.post('/', async (req, res, next) => {
  try {
    const { id, name, phone, email, address, tags, business_type, notes, lead_source, balance_due } = req.body;
    if (!name || !phone) return res.status(400).json({ error: 'name and phone are required' });

    const { rows } = await pool.query(
      `INSERT INTO customers (id, name, phone, email, address, tags, business_type, notes, lead_source, balance_due)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, phone = EXCLUDED.phone, email = EXCLUDED.email,
         address = EXCLUDED.address, tags = EXCLUDED.tags,
         business_type = EXCLUDED.business_type, notes = EXCLUDED.notes,
         lead_source = EXCLUDED.lead_source, balance_due = EXCLUDED.balance_due, deleted_at = NULL
       RETURNING *`,
      [id || null, name, phone, email || null, address || null, tags || [], business_type || null, notes || null, lead_source || null, balance_due || 0]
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
    const { name, phone, email, address, tags, business_type, notes, lead_source, balance_due } = req.body;
    const { rows } = await pool.query(
      `UPDATE customers SET
        name = COALESCE($1, name),
        phone = COALESCE($2, phone),
        email = $3,
        address = $4,
        tags = COALESCE($5, tags),
        business_type = $6,
        notes = $7,
        lead_source = $8,
        balance_due = COALESCE($9, balance_due)
       WHERE id = $10 AND deleted_at IS NULL RETURNING *`,
      [name, phone, email, address, tags, business_type, notes, lead_source, balance_due, id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
    res.json({ customer: rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/customers/:id
// Soft delete: sets deleted_at instead of removing the row, and cascades
// to that customer's purchases/communication log. A hard DELETE would give
// other devices nothing to sync against — they'd never learn the record
// was removed and it would silently reappear on their next pull.
router.delete('/:id', async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rowCount } = await client.query(
      'UPDATE customers SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL',
      [req.params.id]
    );
    if (rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Customer not found' });
    }
    await client.query('UPDATE purchases SET deleted_at = now() WHERE customer_id = $1 AND deleted_at IS NULL', [req.params.id]);
    await client.query('UPDATE communication_log SET deleted_at = now() WHERE customer_id = $1 AND deleted_at IS NULL', [req.params.id]);
    await client.query('COMMIT');
    res.status(204).send();
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

// POST /api/customers/bulk-delete  { ids: [...] }  (used by multi-select "Select All")
router.post('/bulk-delete', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'ids array required' });
    }
    await client.query('BEGIN');
    const { rowCount } = await client.query(
      'UPDATE customers SET deleted_at = now() WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL',
      [ids]
    );
    await client.query('UPDATE purchases SET deleted_at = now() WHERE customer_id = ANY($1::uuid[]) AND deleted_at IS NULL', [ids]);
    await client.query('UPDATE communication_log SET deleted_at = now() WHERE customer_id = ANY($1::uuid[]) AND deleted_at IS NULL', [ids]);
    await client.query('COMMIT');
    res.json({ deleted: rowCount });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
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
      `UPDATE customers SET tags = array(SELECT DISTINCT unnest(tags || $1::text[]))
       WHERE id = ANY($2::uuid[]) AND deleted_at IS NULL`,
      [[tag], ids]
    );
    res.json({ tagged: ids.length });
  } catch (err) {
    next(err);
  }
});

// POST /api/customers/import-contacts
// Body: { contacts: [{ id, name, phone, email }] }
// Kept for devices that call the API directly; the mobile app's contact
// import now writes to local SQLite first (see src/db) and this endpoint
// is invoked by the sync engine per-record instead of in one big batch,
// so a single bad row can't fail the whole import.
router.post('/import-contacts', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { contacts } = req.body;
    if (!Array.isArray(contacts)) return res.status(400).json({ error: 'contacts array required' });

    await client.query('BEGIN');
    let imported = 0;
    let skipped = 0;
    for (const c of contacts) {
      if (!c.phone || !c.name) { skipped++; continue; }
      const result = await client.query(
        `INSERT INTO customers (id, name, phone, email, address, tags, business_type, notes)
         VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (phone) DO NOTHING
         RETURNING id`,
        [c.id || null, c.name, c.phone, c.email || null, c.address || null, c.tags || [], c.business_type || null, c.notes || null]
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
        `INSERT INTO customers (name, phone, email, address, tags, business_type, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (phone) DO UPDATE SET
           name = EXCLUDED.name, email = EXCLUDED.email, address = EXCLUDED.address,
           tags = EXCLUDED.tags, business_type = EXCLUDED.business_type, notes = EXCLUDED.notes,
           deleted_at = NULL
         RETURNING id`,
        [row.name, row.phone, row.email || null, row.address || null, tags, row.business_type || null, row.notes || null]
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
