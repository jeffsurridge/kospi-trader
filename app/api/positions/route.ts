import { notify, q } from '@/lib/db';
import { isCode } from '@/lib/queries';
import { ensureStock } from '@/lib/store';

export const dynamic = 'force-dynamic';

const COLS = `p.id, p.code, p.opened_at, p.entry, p.shares, p.stop, p.initial_stop, p.target, p.note,
              p.closed_at, p.exit_price, s.name, s.market_cap, f.tier, f.score,
              qt.price, qt.change_pct`;
const FROM = `from positions p
              join stocks s on s.code = p.code
              left join fundamentals f on f.code = p.code
              left join quotes qt on qt.code = p.code`;

/** Open positions, plus the 30 most recently closed. */
export async function GET() {
  const open = await q(`select ${COLS} ${FROM} where p.closed_at is null order by p.opened_at desc`);
  const closed = await q(`select ${COLS} ${FROM} where p.closed_at is not null order by p.closed_at desc limit 30`);
  return Response.json({ open, closed });
}

const pos = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

export async function POST(req: Request) {
  const b = await req.json().catch(() => ({}));
  const entry = pos(b.entry);
  const shares = pos(b.shares);
  if (!isCode(b.code) || !entry || !shares) return Response.json({ error: 'code, entry and shares are required' }, { status: 400 });
  if (!(await ensureStock(b.code))) return Response.json({ error: 'unknown stock' }, { status: 404 });
  const stop = pos(b.stop);
  const [row] = await q(
    `insert into positions (code, entry, shares, stop, initial_stop, target, note)
     values ($1, $2, $3, $4, $4, $5, $6) returning id`,
    [b.code, entry, Math.floor(shares), stop, pos(b.target), typeof b.note === 'string' ? b.note : null],
  );
  await notify('positions', b.code); // worker starts streaming quotes for it
  return Response.json({ ok: true, id: row.id });
}

/** Edit entry / shares / stop / target, or close with { close: true, exit_price }. */
export async function PATCH(req: Request) {
  const b = await req.json().catch(() => ({}));
  const id = Number(b.id);
  if (!Number.isInteger(id)) return Response.json({ error: 'bad id' }, { status: 400 });
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, v: unknown) => {
    vals.push(v);
    sets.push(`${col} = $${vals.length}`);
  };
  if ('entry' in b && pos(b.entry)) set('entry', b.entry);
  if ('shares' in b && pos(b.shares)) set('shares', Math.floor(b.shares));
  if ('stop' in b) set('stop', pos(b.stop));
  if ('target' in b) set('target', pos(b.target));
  if ('note' in b) set('note', typeof b.note === 'string' ? b.note : null);
  if (b.close) {
    const exit = pos(b.exit_price);
    if (!exit) return Response.json({ error: 'exit price required' }, { status: 400 });
    set('exit_price', exit);
    sets.push('closed_at = now()');
  }
  if (b.reopen) sets.push('closed_at = null', 'exit_price = null');
  if (!sets.length) return Response.json({ error: 'nothing to update' }, { status: 400 });
  vals.push(id);
  await q(`update positions set ${sets.join(', ')} where id = $${vals.length}`, vals);
  return Response.json({ ok: true });
}

export async function DELETE(req: Request) {
  const id = Number(new URL(req.url).searchParams.get('id'));
  if (!Number.isInteger(id)) return Response.json({ error: 'bad id' }, { status: 400 });
  await q(`delete from positions where id = $1`, [id]);
  return Response.json({ ok: true });
}
