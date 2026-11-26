import { q } from '@/lib/db';
import { ALERT_SELECT } from '@/lib/queries';

export const dynamic = 'force-dynamic';

export async function GET() {
  const alerts = await q(`${ALERT_SELECT} order by a.created_at desc limit 300`);
  return Response.json({ alerts });
}

/** { ids: number[] } marks those read; { all: true } marks everything read. */
export async function PATCH(req: Request) {
  const body = await req.json().catch(() => ({}));
  if (body.all) await q(`update alerts set read = true where not read`);
  else if (Array.isArray(body.ids)) await q(`update alerts set read = true where id = any($1::bigint[])`, [body.ids]);
  return Response.json({ ok: true });
}

/** Clears read alerts. */
export async function DELETE() {
  await q(`delete from alerts where read`);
  return Response.json({ ok: true });
}
