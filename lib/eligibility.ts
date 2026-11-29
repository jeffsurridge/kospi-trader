// One definition of "a D+W setup that passes your filter", shared by the scanner,
// the alert gate and the D+W list, so they can never disagree.
import type { Settings } from './settings';

/** SQL cap label from market cap + price (same rules as lib/capTier.ts). */
export const CAP_SQL = (cap: string, price: string) => `
  case when ${cap} is null then null
       when ${price} > 0 and ${price} < 1000 then 'dog'
       when ${cap} >= 10e12 then 'large'
       when ${cap} >= 2e12 then 'mid'
       when ${cap} >= 300e9 then 'small'
       else 'dog' end`;

/**
 * WHERE clause for an eligible D+W setup. Expects `setups s`, `stocks st`, `fundamentals f`
 * joined. Unscored stocks (no tier / no cap yet) are let through.
 */
export function eligibleSql(s: Settings, firstParam = 1) {
  const p = (i: number) => `$${firstParam + i}`;
  const sql = `(s.confluence
    and s.avg_value >= ${p(0)} and s.close >= ${p(1)}
    and (${p(2)}::bool = false or s.d_stack)
    and (f.tier is null or f.tier <= ${p(3)})
    and (st.market_cap is null or ${CAP_SQL('st.market_cap', 's.close')} = any(${p(4)}::text[])))`;
  const caps = s.setupCaps?.length ? s.setupCaps : ['large', 'mid', 'small', 'dog'];
  return { sql, params: [s.minAvgValueKrw, s.minPrice, s.requireEmaStack, s.setupMaxTier ?? 3, caps] as unknown[] };
}

export const SETUP_JOINS = `
  from setups s
  left join stocks st on st.code = s.code
  left join fundamentals f on f.code = s.code`;
