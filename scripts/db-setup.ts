// Creates the kospi_trader database (if missing) and applies db/schema.sql.
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url || url.includes('YOUR_PASSWORD')) {
    console.error('Set DATABASE_URL in .env first (your Postgres password).');
    process.exit(1);
  }
  const target = new URL(url);
  const dbName = target.pathname.slice(1) || 'kospi_trader';

  const admin = new URL(url);
  admin.pathname = '/postgres';
  const c = new pg.Client({ connectionString: admin.toString() });
  await c.connect();
  const exists = await c.query('select 1 from pg_database where datname = $1', [dbName]);
  if (!exists.rowCount) {
    await c.query(`create database "${dbName.replace(/"/g, '')}"`);
    console.log(`Created database ${dbName}`);
  } else {
    console.log(`Database ${dbName} already exists`);
  }
  await c.end();

  const db = new pg.Client({ connectionString: url });
  await db.connect();
  await db.query(fs.readFileSync(path.join(process.cwd(), 'db', 'schema.sql'), 'utf8'));
  await db.end();
  console.log('Schema applied.');
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
