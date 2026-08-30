const express = require('express');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

const VALID_PRODUCT_TYPES = ['coil', 'retail', 'stonecoated'];

// GET /api/products — the shared price list every staff phone reads from
// when building a quote, so quotes stay consistent no matter who's typing.
router.get('/', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM products WHERE deleted_at IS NULL ORDER BY product_type, name'
    );
    res.json({ products: rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/products  { id?, name, product_type, unit_price }
// Accepts an optional client-supplied id, same upsert pattern as every
// other syncable entity, so a price added offline keeps its identity.
router.post('/', async (req, res, next) => {
  try {
    const { id, name, product_type, unit_price } = req.body;
    if (!name || !product_type || unit_price == null) {
      return res.status(400).json({ error: 'name, product_type, and unit_price are required' });
    }
    if (!VALID_PRODUCT_TYPES.includes(product_type)) {
      return res.status(400).json({ error: `product_type must be one of ${VALID_PRODUCT_TYPES.join(', ')}` });
    }
    const { rows } = await pool.query(
      `INSERT INTO products (id, name, product_type, unit_price)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, product_type = EXCLUDED.product_type,
         unit_price = EXCLUDED.unit_price, deleted_at = NULL
       RETURNING *`,
      [id || null, name, product_type, unit_price]
    );
    res.status(201).json({ product: rows[0] });
  } catch (err) {
    next(err);
  }
});

// PUT /api/products/:id
router.put('/:id', async (req, res, next) => {
  try {
    const { name, product_type, unit_price } = req.body;
    const { rows } = await pool.query(
      `UPDATE products SET name = COALESCE($1, name), product_type = COALESCE($2, product_type),
        unit_price = COALESCE($3, unit_price)
       WHERE id = $4 AND deleted_at IS NULL RETURNING *`,
      [name, product_type, unit_price, req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Product not found' });
    res.json({ product: rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/products/:id  (soft delete)
router.delete('/:id', async (req, res, next) => {
  try {
    const { rowCount } = await pool.query(
      'UPDATE products SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL',
      [req.params.id]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Product not found' });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

module.exports = router;
