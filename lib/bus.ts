// One shared Postgres LISTEN connection for the Next.js server, fanned out to SSE clients.
import { EventEmitter } from 'node:events';
import pg from 'pg';

const g = globalThis as unknown as { __kospiBus?: EventEmitter };

export function getBus(): EventEmitter {
  if (g.__kospiBus) return g.__kospiBus;
  const bus = new EventEmitter();
  bus.setMaxListeners(200);
  g.__kospiBus = bus;

  const connect = async () => {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    const retry = () => {
      client.removeAllListeners();
      client.end().catch(() => {});
      setTimeout(connect, 3000);
    };
    client.on('notification', (m) => bus.emit(m.channel, m.payload));
    client.on('error', retry);
    try {
      await client.connect();
      await client.query('LISTEN alerts; LISTEN quotes; LISTEN setups;');
    } catch {
      retry();
    }
  };
  connect();
  return bus;
}
