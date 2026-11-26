import { getBus } from '@/lib/bus';
import { q } from '@/lib/db';
import { ALERT_SELECT } from '@/lib/queries';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Server-Sent Events: pushes alerts, quotes and setup changes to the open dashboard. */
export async function GET(req: Request) {
  const bus = getBus();
  const enc = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(chunk));
        } catch {
          closed = true;
        }
      };
      const send = (event: string, data: unknown) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

      const onAlert = async (id: string) => {
        const rows = await q(`${ALERT_SELECT} where a.id = $1`, [Number(id)]);
        if (rows[0]) send('alert', rows[0]);
      };
      // Coalesce quote bursts into one push. First push is everything, after that only what changed.
      let quoteTimer: ReturnType<typeof setTimeout> | null = null;
      let since: Date | null = null;
      const onQuotes = () => {
        if (quoteTimer) return;
        quoteTimer = setTimeout(async () => {
          quoteTimer = null;
          const startedAt = new Date(Date.now() - 2_000);
          const rows = await q(
            `select code, price, prev_close, change_pct, open, high, low, volume, value, status, updated_at
             from quotes where $1::timestamptz is null or updated_at >= $1`,
            [since],
          );
          since = startedAt;
          if (rows.length) send('quotes', rows);
        }, 250);
      };
      const onSetups = () => send('setups', {});

      bus.on('alerts', onAlert);
      bus.on('quotes', onQuotes);
      bus.on('setups', onSetups);
      const ping = setInterval(() => write(': ping\n\n'), 20_000);

      cleanup = () => {
        closed = true;
        bus.off('alerts', onAlert);
        bus.off('quotes', onQuotes);
        bus.off('setups', onSetups);
        clearInterval(ping);
        if (quoteTimer) clearTimeout(quoteTimer);
      };
      req.signal.addEventListener('abort', () => {
        cleanup();
        try {
          controller.close();
        } catch {}
      });

      send('hello', { at: Date.now() });
      onQuotes();
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
