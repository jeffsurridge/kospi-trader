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

/**
 * Extra WHERE clause for a sniper setup (on top of eligibleSql). `s.close` is the last completed
 * daily close, which is also this week's price so far.
 *  - the weekly close has been above its 9 EMA for 1..maxWeeks weeks (a fresh turn)
 *  - price is 0..N weekly ATRs above the weekly 9 EMA, and 0..N daily ATRs above the daily 9 EMA
 *  - the daily 9 EMA is rising
 */
export function sniperSql(s: Settings, firstParam = 1) {
  const p = (i: number) => `$${firstParam + i}`;
  const sql = `(s.w_above between 1 and ${p(0)}
    and s.w_atr > 0 and s.close > s.w_ema9 and (s.close - s.w_ema9) / s.w_atr <= ${p(1)}
    and s.d_atr > 0 and s.close > s.d_ema9 and (s.close - s.d_ema9) / s.d_atr <= ${p(2)}
    and s.d_ema9 > s.d_ema9_prev)`;
  return { sql, params: [s.sniperMaxWeeks ?? 2, s.sniperWeeklyAtr ?? 1, s.sniperDailyAtr ?? 1] as unknown[] };
}

export const SETUP_JOINS = `
  from setups s
  left join stocks st on st.code = s.code
  left join fundamentals f on f.code = s.code`;
