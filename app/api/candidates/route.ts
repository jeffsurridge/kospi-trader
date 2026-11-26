import { q } from '@/lib/db';
import { eligibleSql, SETUP_JOINS } from '@/lib/eligibility';
import { getSettings } from '@/lib/settings';

export const dynamic = 'force-dynamic';

export async function GET() {
  const s = await getSettings();
  const e = eligibleSql(s);
  // "base" = liquid D+W confluence before your tier/cap filter, so the tab can show "x of y".
  const base = `(s.confluence and s.avg_value >= $1 and s.close >= $2 and ($3::bool = false or s.d_stack))`;
  const candidates = await q(
    `select s.*, coalesce(st.name, s.code) as name, st.market, st.market_cap, (w.code is not null) as watch,
            ${e.sql} as eligible, ${base} as base,
            q.price, q.change_pct, q.volume, q.value, f.tier, f.score
     ${SETUP_JOINS}
     left join watchlist w on w.code = s.code
     left join quotes q on q.code = s.code
     where ${base} or w.code is not null`,
    e.params,
  );
  const [stats] = await q(
    `select count(*) as scanned, count(*) filter (where confluence) as confluence, max(as_of) as as_of from setups`,
  );
  return Response.json({ candidates, stats });
}
