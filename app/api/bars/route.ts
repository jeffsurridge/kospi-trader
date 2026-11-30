import { aggregateMinutes, atr, ema, sma, toWeekly } from '@/lib/indicators';
import { chartTime } from '@/lib/kst';
import { isChartCode } from '@/lib/queries';
import { getSettings } from '@/lib/settings';
import { q } from '@/lib/db';
import { loadDaily, loadMinutes, syncDaily, syncMinutes } from '@/lib/store';
import { fetchHourlyHistory } from '@/lib/yahoo';

export const dynamic = 'force-dynamic';

type ChartBar = { time: string | number; o: number; h: number; l: number; c: number; v: number };

export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const tf = url.searchParams.get('tf') ?? '10';
  if (!isChartCode(code)) return Response.json({ error: 'bad code' }, { status: 400 });
  const s = await getSettings();

  let bars: ChartBar[];
  try {
    if (tf === 'D' || tf === 'W') {
      await syncDaily(code, { onlyIfStale: true });
      let daily = await loadDaily(code);
      if (tf === 'W') daily = toWeekly(daily);
      bars = daily.map((b) => ({ time: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }));
    } else {
      const n = Number(tf);
      if (![1, 3, 5, 10, 15, 30, 60, 240].includes(n)) return Response.json({ error: 'bad tf' }, { status: 400 });
      await syncMinutes(code, { maxAgeMs: 60_000 });
      // 45 days of stored minutes, so the 200 SMA has history as it builds up
      let src = await loadMinutes(code, 45);
      if (n >= 60) {
        // 1h / 4h: we only hold about a week of minutes, so older candles come from Yahoo's hourly
        // bars. Our minutes take over from the first full day we have (that day's start is the cut).
        const KST = 9 * 3600_000;
        const cut = src.length ? (Math.floor((src[0].ts + KST) / 86_400_000) + 1) * 86_400_000 - KST : Infinity;
        const [st] = await q<{ market: string }>(`select market from stocks where code = $1`, [code]);
        const hist = (await fetchHourlyHistory(code, st?.market ?? null)).filter((b) => b.ts < cut);
        src = [...hist, ...src.filter((b) => b.ts >= cut)];
      }
      bars = aggregateMinutes(src, n).map((b) => ({
        time: chartTime(b.ts),
        o: b.o,
        h: b.h,
        l: b.l,
        c: b.c,
        v: b.v,
      }));
    }
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 502 });
  }

  const closes = bars.map((b) => b.c);
  const line = (vals: (number | null)[]) =>
    vals.flatMap((v, i) => (v == null ? [] : [{ time: bars[i].time, value: v }]));

  return Response.json({
    bars,
    ema9: line(ema(closes, 9)),
    ema20: line(ema(closes, 20)),
    ema50: line(ema(closes, 50)),
    sma200: line(sma(closes, 200)),
    atr: atr(bars, s.atrPeriod).at(-1) ?? null,
  });
}
