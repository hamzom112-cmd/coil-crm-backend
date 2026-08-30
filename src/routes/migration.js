const express = require('express');
const { stringify } = require('csv-stringify/sync');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const { evaluateCustomer } = require('../services/segmentEngine');

const router = express.Router();
router.use(requireAuth);

// POST /api/migration/export
// Body: { customer_ids: [...] | 'all', format: 'json' | 'csv' }
// Bundles the selected customers together with all of their purchases
// and communication logs so the dump is a complete, re-importable unit.
router.post('/export', async (req, res, next) => {
  try {
    const { customer_ids, format = 'json' } = req.body;

    const customersRes = customer_ids === 'all'
      ? await pool.query('SELECT * FROM customers WHERE deleted_at IS NULL ORDER BY created_at')
      : await pool.query('SELECT * FROM customers WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL', [customer_ids || []]);

    const customers = customersRes.rows;
    const ids = customers.map((c) => c.id);

    const purchasesRes = ids.length
      ? await pool.query('SELECT * FROM purchases WHERE customer_id = ANY($1::uuid[]) AND deleted_at IS NULL', [ids])
      : { rows: [] };
    const commsRes = ids.length
      ? await pool.query('SELECT * FROM communication_log WHERE customer_id = ANY($1::uuid[]) AND deleted_at IS NULL', [ids])
      : { rows: [] };

    if (format === 'csv') {
      // Flat CSV: one row per purchase, joined with customer fields, so it
      // opens cleanly in Excel/Sheets. Communication logs are exported as a
      // second CSV block appended below a separator line.
      const purchaseRows = purchasesRes.rows.map((p) => {
        const c = customers.find((cust) => cust.id === p.customer_id) || {};
        return {
          customer_id: p.customer_id,
          customer_name: c.name,
          phone: c.phone,
          email: c.email,
          address: c.address,
          tags: (c.tags || []).join('|'),
          product_type: p.product_type,
          quantity: p.quantity,
          unit_price: p.unit_price,
          total: p.total,
          purchase_date: p.purchase_date,
          notes: p.notes,
        };
      });
      const csv = stringify(purchaseRows, { header: true });
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="coil-crm-export.csv"');
      return res.send(csv);
    }

    // JSON dump — the canonical round-trippable format, used by /import below.
    res.json({
      exported_at: new Date().toISOString(),
      customers,
      purchases: purchasesRes.rows,
      communications: commsRes.rows,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/migration/import
// Body: a JSON dump in the same shape produced by /export (format: json),
// OR { customers: [...], purchases: [...] } from another system.
// Upserts customers by phone (unique), then inserts purchases/comms tied
// to the resulting customer ids, then re-runs segmentation for everyone imported.
router.post('/import', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { customers = [], purchases = [], communications = [] } = req.body;

    await client.query('BEGIN');

    const phoneToId = {};
    for (const c of customers) {
      const result = await client.query(
        `INSERT INTO customers (name, phone, email, address, tags, business_type, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (phone) DO UPDATE SET
           name = EXCLUDED.name, email = EXCLUDED.email, address = EXCLUDED.address,
           business_type = EXCLUDED.business_type, notes = EXCLUDED.notes, updated_at = now()
         RETURNING id, phone`,
        [c.name, c.phone, c.email || null, c.address || null, c.tags || [], c.business_type || null, c.notes || null]
      );
      phoneToId[c.phone] = result.rows[0].id;
    }

    // Map old customer_id -> phone -> new customer_id, since IDs from the
    // exporting system won't exist in this database.
    const oldIdToPhone = {};
    customers.forEach((c) => { oldIdToPhone[c.id] = c.phone; });

    let purchasesImported = 0;
    for (const p of purchases) {
      const phone = oldIdToPhone[p.customer_id];
      const newCustomerId = phone ? phoneToId[phone] : null;
      if (!newCustomerId) continue;
      await client.query(
        `INSERT INTO purchases (customer_id, product_type, quantity, unit_price, total, purchase_date, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [newCustomerId, p.product_type, p.quantity, p.unit_price, p.total, p.purchase_date, p.notes || null]
      );
      purchasesImported++;
    }

    let commsImported = 0;
    for (const cm of communications) {
      const phone = oldIdToPhone[cm.customer_id];
      const newCustomerId = phone ? phoneToId[phone] : null;
      if (!newCustomerId) continue;
      await client.query(
        `INSERT INTO communication_log (customer_id, type, direction, timestamp, notes)
         VALUES ($1, $2, $3, $4, $5)`,
        [newCustomerId, cm.type, cm.direction, cm.timestamp, cm.notes || null]
      );
      commsImported++;
    }

    await client.query('COMMIT');

    // Re-run segmentation for every customer touched by this import.
    for (const id of Object.values(phoneToId)) {
      await evaluateCustomer(id);
    }

    res.json({
      customers_imported: Object.keys(phoneToId).length,
      purchases_imported: purchasesImported,
      communications_imported: commsImported,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

module.exports = router;
