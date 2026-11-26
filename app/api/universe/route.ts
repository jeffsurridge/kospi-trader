import { q } from '@/lib/db';

export const dynamic = 'force-dynamic';

const SORTS: Record<string, string> = {
  value: 'q.value desc nulls last',
  gain: 'q.change_pct desc nulls last',
  loss: 'q.change_pct asc nulls last',
  name: 'st.name asc',
  cap: 'st.market_cap desc nulls last',
  fund: 'f.score desc nulls last, q.value desc nulls last',
};

/** Every listed Korean stock with its latest quote and setup flags. */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const market = p.get('market') ?? 'ALL';
  const sort = SORTS[p.get('sort') ?? 'value'] ?? SORTS.value;
  const term = (p.get('q') ?? '').trim();
  const limit = Math.min(Math.max(Number(p.get('limit')) || 200, 1), 3000);

  const where = `st.listed
    and ($1::text = 'ALL' or st.market = $1)
    and ($2::text = '' or st.code like upper($2) || '%' or st.name ilike '%' || $2 || '%')`;

  const rows = await q(
    `select st.code, st.name, st.market, st.market_cap, (w.code is not null) as watch,
            su.daily_ok, su.weekly_ok, su.d_stack, su.confluence,
            q.price, q.change_pct, q.value, q.volume, f.tier, f.score
     from stocks st
     left join quotes q on q.code = st.code
     left join fundamentals f on f.code = st.code
     left join setups su on su.code = st.code
     left join watchlist w on w.code = st.code
     where ${where}
     order by ${sort}, st.code
     limit $3`,
    [market, term, limit],
  );
  const [{ total }] = await q(`select count(*) as total from stocks st where ${where}`, [market, term]);
  return Response.json({ rows, total });
}
