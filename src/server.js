// Evermetal Sales OS — sync server.
// Each phone sends the clients/enquiries it changed and receives what the
// other phones changed. The newest edit of a record wins. No logins: the app
// carries a private key (APP_KEY) that must match the one set on Render.
//
// Uses NEW tables (evm_*). Tables from the old Coil CRM are left untouched.
require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const { Pool } = require('pg');

const APP_KEY = process.env.APP_KEY || '';
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.PG_POOL_MAX) || 5 });
pool.on('error', (err) => console.error('Database connection error', err.message));

// docs = quotations, price list, coil stock, to-dos, settings (each carries its own 'kind')
const TABLES = { contacts: 'evm_contacts', enquiries: 'evm_enquiries', docs: 'evm_docs' };
const PULL_LIMIT = 2000;
const MAX_PUSH = 1000;

async function setup() {
  await pool.query(`
    CREATE SEQUENCE IF NOT EXISTS evm_rev;
    CREATE TABLE IF NOT EXISTS evm_contacts (
      id TEXT PRIMARY KEY, data JSONB NOT NULL, updated_at BIGINT NOT NULL DEFAULT 0, rev BIGINT NOT NULL);
    CREATE INDEX IF NOT EXISTS evm_contacts_rev ON evm_contacts (rev);
    CREATE TABLE IF NOT EXISTS evm_enquiries (
      id TEXT PRIMARY KEY, data JSONB NOT NULL, updated_at BIGINT NOT NULL DEFAULT 0, rev BIGINT NOT NULL);
    CREATE INDEX IF NOT EXISTS evm_enquiries_rev ON evm_enquiries (rev);
    CREATE TABLE IF NOT EXISTS evm_docs (
      id TEXT PRIMARY KEY, data JSONB NOT NULL, updated_at BIGINT NOT NULL DEFAULT 0, rev BIGINT NOT NULL);
    CREATE INDEX IF NOT EXISTS evm_docs_rev ON evm_docs (rev);
    CREATE TABLE IF NOT EXISTS evm_devices (
      name TEXT PRIMARY KEY, last_seen TIMESTAMPTZ NOT NULL DEFAULT now(), version TEXT);
  `);
}

function keyOk(given) {
  if (!APP_KEY || typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(APP_KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function requireKey(req, res, next) {
  if (!APP_KEY) return res.status(503).json({ error: 'Server not set up yet: APP_KEY is missing on Render.' });
  if (!keyOk(req.get('x-app-key'))) return res.status(401).json({ error: 'Wrong app key.' });
  return next();
}

function cleanRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r) => r && typeof r === 'object' && typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 120)
    .slice(0, MAX_PUSH)
    .map((r) => ({ ...r, updated_at: Number(r.updated_at) || 0 }));
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '5mb' }));

app.get(['/health', '/api/health'], async (req, res) => {
  let db = false;
  try { await pool.query('SELECT 1'); db = true; } catch (e) { db = false; }
  res.json({ ok: true, app: 'evermetal-sales-os', configured: !!APP_KEY, db, time: new Date().toISOString() });
});

app.post('/api/sync', requireKey, async (req, res, next) => {
  const body = req.body || {};
  const device = String(body.device || '').trim().slice(0, 60);
  if (!device) return res.status(400).json({ error: 'Missing phone name.' });
  const since = Math.max(0, Number(body.since) || 0);
  const incoming = { contacts: cleanRows(body.contacts), enquiries: cleanRows(body.enquiries), docs: cleanRows(body.docs) };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [kind, table] of Object.entries(TABLES)) {
      for (const r of incoming[kind]) {
        // Only replace a stored record if this edit is newer
        await client.query(
          `INSERT INTO ${table} (id, data, updated_at, rev) VALUES ($1, $2::jsonb, $3, nextval('evm_rev'))
           ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at, rev = EXCLUDED.rev
           WHERE ${table}.updated_at < EXCLUDED.updated_at`,
          [r.id, JSON.stringify(r), r.updated_at]
        );
      }
    }
    await client.query(
      `INSERT INTO evm_devices (name, last_seen, version) VALUES ($1, now(), $2)
       ON CONFLICT (name) DO UPDATE SET last_seen = now(), version = EXCLUDED.version`,
      [device, String(body.version || '').slice(0, 20)]
    );
    await client.query('COMMIT');

    const out = { rev: since, more: false };
    const cappedAt = [];
    for (const [kind, table] of Object.entries(TABLES)) {
      const r = await client.query(
        `SELECT data, rev FROM ${table} WHERE rev > $1 ORDER BY rev ASC LIMIT ${PULL_LIMIT}`, [since]
      );
      out[kind] = r.rows.map((x) => x.data);
      for (const x of r.rows) out.rev = Math.max(out.rev, Number(x.rev));
      if (r.rows.length === PULL_LIMIT) cappedAt.push(Number(r.rows[r.rows.length - 1].rev));
    }
    // A table was cut off: only move the bookmark up to what was fully sent
    if (cappedAt.length) {
      out.more = true;
      out.rev = Math.min(...cappedAt);
    }
    const d = await client.query('SELECT name, last_seen FROM evm_devices ORDER BY last_seen DESC LIMIT 20');
    out.devices = d.rows;
    res.json(out);
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (ignored) { /* already closed */ }
    next(e);
  } finally {
    client.release();
  }
});

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Server error. Please try again.' });
});

const PORT = process.env.PORT || 4000;
setup()
  .then(() => app.listen(PORT, () => console.log(`Evermetal Sales OS server on port ${PORT} (key ${APP_KEY ? 'set' : 'MISSING'})`)))
  .catch((e) => {
    console.error('Could not prepare database tables:', e.message);
    process.exit(1);
  });

module.exports = app;
