import { q } from '@/lib/db';
import { isChartCode } from '@/lib/queries';

export const dynamic = 'force-dynamic';

const KINDS: Record<string, number> = { hline: 1, trend: 2, rect: 2 };
const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const isPoints = (v: unknown, n: number) =>
  Array.isArray(v) &&
  v.length === n &&
  v.every((x) => x && Number.isFinite(x.t) && Number.isFinite(x.p) && x.p > 0);
const COLS = `id::int as id, code, kind, points, color`;

/** Drawings for one stock. */
export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get('code');
  if (!isChartCode(code)) return Response.json({ error: 'bad code' }, { status: 400 });
  const drawings = await q(`select ${COLS} from chart_drawings where code = $1 order by id`, [code]);
  return Response.json({ drawings });
}

/** { code, kind, points, color } -> the saved drawing. */
export async function POST(req: Request) {
  const b = await req.json().catch(() => ({}));
  if (!isChartCode(b.code) || !(b.kind in KINDS) || !isPoints(b.points, KINDS[b.kind]) || !isColor(b.color)) {
    return Response.json({ error: 'bad drawing' }, { status: 400 });
  }
  const points = b.points.map((x: { t: number; p: number }) => ({ t: x.t, p: x.p }));
  const [row] = await q(
    `insert into chart_drawings (code, kind, points, color) values ($1, $2, $3, $4) returning ${COLS}`,
    [b.code, b.kind, JSON.stringify(points), b.color],
  );
  return Response.json({ drawing: row });
}

/** { id, color } recolours a drawing. */
export async function PATCH(req: Request) {
  const b = await req.json().catch(() => ({}));
  if (!Number.isInteger(b.id) || !isColor(b.color)) return Response.json({ error: 'bad request' }, { status: 400 });
  await q(`update chart_drawings set color = $2 where id = $1`, [b.id, b.color]);
  return Response.json({ ok: true });
}

/** ?id=… deletes one drawing; ?code=…&all=1 clears a stock. */
export async function DELETE(req: Request) {
  const url = new URL(req.url);
  const id = Number(url.searchParams.get('id'));
  const code = url.searchParams.get('code');
  if (Number.isInteger(id) && id > 0) await q(`delete from chart_drawings where id = $1`, [id]);
  else if (isChartCode(code) && url.searchParams.get('all') === '1') await q(`delete from chart_drawings where code = $1`, [code]);
  else return Response.json({ error: 'bad request' }, { status: 400 });
  return Response.json({ ok: true });
}
