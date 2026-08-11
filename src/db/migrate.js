// Runs all .sql files in ./migrations in order, then seeds an admin user
// from ADMIN_EMAIL / ADMIN_PASSWORD in .env (only if it doesn't exist yet).
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const pool = require('./pool');

async function run() {
  const dir = path.join(__dirname, 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

  const client = await pool.connect();
  try {
    for (const file of files) {
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      console.log(`Applying migration: ${file}`);
      await client.query(sql);
    }

    const email = process.env.ADMIN_EMAIL;
    const password = process.env.ADMIN_PASSWORD;
    if (email && password) {
      const existing = await client.query('SELECT id FROM users WHERE email = $1', [email]);
      if (existing.rowCount === 0) {
        const hash = await bcrypt.hash(password, 10);
        await client.query(
          'INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3)',
          [email, hash, 'Admin']
        );
        console.log(`Seeded admin user: ${email}`);
      } else {
        console.log('Admin user already exists, skipping seed.');
      }
      await client.query("UPDATE users SET role = 'admin' WHERE email = $1", [email]);
      await client.query(
        'UPDATE customers SET owner_id = (SELECT id FROM users WHERE email = $1) WHERE owner_id IS NULL',
        [email]
      );
    }

    console.log('Migrations complete.');
  } finally {
    client.release();
    await pool.end();
  }
}

run().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
