import { q } from '@/lib/db';
import { isCode } from '@/lib/queries';
import { priceRange } from '@/lib/priceRange';
import { getSettings } from '@/lib/settings';
import { evaluateDailyWeekly } from '@/lib/strategy';
import { loadDaily, syncDaily } from '@/lib/store';

export const dynamic = 'force-dynamic';

/** Everything the detail panel needs for one stock (works for any stock, not just candidates). */
export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get('code');
  if (!isCode(code)) return Response.json({ error: 'bad code' }, { status: 400 });
  const s = await getSettings();
  await syncDaily(code, { onlyIfStale: true }).catch(() => {});
  const bars = await loadDaily(code);
  const daily = evaluateDailyWeekly(bars, s.atrPeriod);
  const range = await priceRange(code, bars);
  const [row] = await q(
    `select st.name, st.name_en, st.market, st.market_cap, (w.code is not null) as watch, (sw.code is not null) as snipe, coalesce(su.intraday, '{}'::jsonb) as intraday,
            q.price, q.change_pct, q.high, q.low, q.volume, q.value, q.updated_at
     from (select $1::text as code) c
     left join stocks st on st.code = c.code
     left join watchlist w on w.code = c.code
     left join sniper_watchlist sw on sw.code = c.code
     left join setups su on su.code = c.code
     left join quotes q on q.code = c.code`,
    [code],
  );
  return Response.json({ ...row, code, daily, range });
}
