import { q } from '@/lib/db';
import { refreshFundamentals } from '@/lib/fundStore';
import { isCode } from '@/lib/queries';

export const dynamic = 'force-dynamic';

const select = (code: string) =>
  q(
    `select f.code, f.score, f.tier, f.pending_tier, f.metrics, f.biggest_risk, f.summary, f.updated_at,
            f.raw->'per' as per, f.raw->'pbr' as pbr, f.raw->'dividendYield' as dividend_yield,
            i.name as sector
     from fundamentals f
     left join stocks st on st.code = f.code
     left join industries i on i.no = st.industry_code
     where f.code = $1`,
    [code],
  );

/** Fundamentals scorecard for one stock. Scores it on the spot if it hasn't been (or is >1 day old). */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  if (!isCode(code)) return Response.json({ error: 'bad code' }, { status: 400 });
  let [row] = await select(code);
  const stale = !row || row.tier == null || Date.now() - new Date(row.updated_at).getTime() > 86_400_000;
  if (stale || url.searchParams.get('refresh') === '1') {
    try {
      await refreshFundamentals(code);
      [row] = await select(code);
    } catch (e) {
      if (!row) return Response.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 502 });
    }
  }
  return Response.json(row ?? null);
}
