import { notify, q } from '@/lib/db';
import { isCode } from '@/lib/queries';
import { ensureStock } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const { code } = await req.json().catch(() => ({}));
  if (!isCode(code)) return Response.json({ error: 'bad code' }, { status: 400 });
  if (!(await ensureStock(code))) return Response.json({ error: 'unknown stock' }, { status: 404 });
  await q(`insert into watchlist (code) values ($1) on conflict do nothing`, [code]);
  await q(`insert into setups (code) values ($1) on conflict do nothing`, [code]);
  await notify('watchlist', code); // worker syncs + evaluates it right away
  await notify('setups');
  return Response.json({ ok: true });
}

export async function DELETE(req: Request) {
  const code = new URL(req.url).searchParams.get('code');
  if (!isCode(code)) return Response.json({ error: 'bad code' }, { status: 400 });
  await q(`delete from watchlist where code = $1`, [code]);
  await notify('setups');
  return Response.json({ ok: true });
}
