// Auto-segmentation engine.
// Rules live in the `segments` table as JSON, e.g.:
//   { "type": "count_gt", "product_type": "coil", "value": 10 }
//   { "type": "any_purchase", "product_type": "stonecoated" }
//   { "type": "only_product_type", "product_type": "retail" }
//
// evaluateCustomer() pulls a customer's purchase history and checks it
// against every rule, then syncs customer_segments so only 'auto'
// assignments are added/removed — manual overrides are preserved.

const pool = require('../db/pool');

function ruleMatches(rule, purchases) {
  switch (rule.type) {
    case 'count_gt': {
      const count = purchases.filter((p) => p.product_type === rule.product_type).length;
      return count > rule.value;
    }
    case 'any_purchase': {
      return purchases.some((p) => p.product_type === rule.product_type);
    }
    case 'only_product_type': {
      if (purchases.length === 0) return false;
      return purchases.every((p) => p.product_type === rule.product_type);
    }
    case 'total_spend_gt': {
      const total = purchases.reduce((sum, p) => sum + Number(p.total), 0);
      return total > rule.value;
    }
    default:
      return false;
  }
}

async function evaluateCustomer(customerId, client = pool) {
  const purchasesRes = await client.query(
    'SELECT product_type, total FROM purchases WHERE customer_id = $1 AND deleted_at IS NULL',
    [customerId]
  );
  const purchases = purchasesRes.rows;

  const segmentsRes = await client.query('SELECT id, name, rule_json FROM segments WHERE deleted_at IS NULL');
  const segments = segmentsRes.rows;

  const matchedSegmentIds = segments
    .filter((s) => ruleMatches(s.rule_json, purchases))
    .map((s) => s.id);

  // Current auto-assigned segments for this customer
  const currentRes = await client.query(
    `SELECT segment_id FROM customer_segments WHERE customer_id = $1 AND assigned_by = 'auto'`,
    [customerId]
  );
  const currentAutoIds = currentRes.rows.map((r) => r.segment_id);

  const toAdd = matchedSegmentIds.filter((id) => !currentAutoIds.includes(id));
  const toRemove = currentAutoIds.filter((id) => !matchedSegmentIds.includes(id));

  for (const segmentId of toAdd) {
    await client.query(
      `INSERT INTO customer_segments (customer_id, segment_id, assigned_by)
       VALUES ($1, $2, 'auto')
       ON CONFLICT (customer_id, segment_id) DO NOTHING`,
      [customerId, segmentId]
    );
  }
  for (const segmentId of toRemove) {
    await client.query(
      `DELETE FROM customer_segments
       WHERE customer_id = $1 AND segment_id = $2 AND assigned_by = 'auto'`,
      [customerId, segmentId]
    );
  }

  // Keep the human-readable tags[] column on customers in sync too,
  // merging auto segment names with any manually-added tags.
  const allSegmentNamesRes = await client.query(
    `SELECT s.name FROM customer_segments cs
     JOIN segments s ON s.id = cs.segment_id
     WHERE cs.customer_id = $1`,
    [customerId]
  );
  const segmentNames = allSegmentNamesRes.rows.map((r) => r.name);

  const customerRes = await client.query('SELECT tags FROM customers WHERE id = $1', [customerId]);
  const existingTags = customerRes.rows[0]?.tags || [];
  const systemSegmentNames = segments.filter((s) => s).map((s) => s.name);
  const manualTags = existingTags.filter((t) => !systemSegmentNames.includes(t));
  const mergedTags = Array.from(new Set([...manualTags, ...segmentNames]));

  await client.query('UPDATE customers SET tags = $1 WHERE id = $2', [
    mergedTags,
    customerId,
  ]);

  return { matchedSegmentIds, tags: mergedTags };
}

async function evaluateAllCustomers() {
  const { rows } = await pool.query('SELECT id FROM customers WHERE deleted_at IS NULL');
  for (const row of rows) {
    await evaluateCustomer(row.id);
  }
  return rows.length;
}

module.exports = { evaluateCustomer, evaluateAllCustomers, ruleMatches };
