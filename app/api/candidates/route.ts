import { q } from '@/lib/db';
import { eligibleSql, SETUP_JOINS, sniperSql } from '@/lib/eligibility';
import { getSettings } from '@/lib/settings';

export const dynamic = 'force-dynamic';

export async function GET() {
  const s = await getSettings();
  const e = eligibleSql(s);
  const sn = sniperSql(s, 1 + e.params.length);
  // "base" = liquid D+W confluence before your tier/cap filter, so the tab can show "x of y".
  const base = `(s.confluence and s.avg_value >= $1 and s.close >= $2 and ($3::bool = false or s.d_stack))`;
  const candidates = await q(
    `select s.*, coalesce(st.name, s.code) as name, st.market, st.market_cap, (w.code is not null) as watch,
            (sw.code is not null) as snipe,
            ${e.sql} as eligible, ${base} as base, coalesce(${e.sql} and ${sn.sql}, false) as sniper,
            (s.close - s.d_ema9) / nullif(s.d_atr, 0) as d_ext, (s.close - s.w_ema9) / nullif(s.w_atr, 0) as w_ext,
            q.price, q.change_pct, q.volume, q.value, f.tier, f.score
     ${SETUP_JOINS}
     left join watchlist w on w.code = s.code
     left join sniper_watchlist sw on sw.code = s.code
     left join quotes q on q.code = s.code
     where ${base} or w.code is not null or sw.code is not null`,
    [...e.params, ...sn.params],
  );
  const [stats] = await q(
    `select count(*) as scanned, count(*) filter (where confluence) as confluence, max(as_of) as as_of from setups`,
  );
  return Response.json({ candidates, stats });
}
