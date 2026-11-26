import pg from 'pg';

// bigint/count -> number, date -> 'YYYY-MM-DD' string
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1082, (v) => v);

const g = globalThis as unknown as { __kospiPool?: pg.Pool };

export const pool: pg.Pool =
  g.__kospiPool ?? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
g.__kospiPool = pool;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function q<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  const r = await pool.query(text, params);
  return r.rows as T[];
}

export async function notify(channel: string, payload = '') {
  await pool.query('select pg_notify($1, $2)', [channel, payload]);
}
