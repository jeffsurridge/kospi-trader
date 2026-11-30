// Trading rules
//
// 1. Higher timeframe confluence (longs): the last COMPLETED daily close and the last
//    COMPLETED weekly close are both above their 9 EMA.
// 2. Entry timeframe (5m / 10m), confluence stocks only:
//    idle  -> armed      after `aboveBars` consecutive closes above the 9 EMA   => WATCH ping
//    armed -> triggered  when a bar's low pulls back to within tol% of the 9 EMA => ENTRY ping
//    any   -> idle       when a bar closes more than tol% below the 9 EMA (setup failed)
//    triggered -> armed  (silently) after `aboveBars` fresh bars that hold clear above the EMA,
//                        so a second pullback can ping again.
// 3. Sniper (a tighter subset of 1, see sniperSql in lib/eligibility.ts): the weekly close has been
//    above its 9 EMA for only 1-2 weeks, price is within N ATR of the weekly and daily 9 EMAs (not
//    fanned out), and the daily 9 EMA is rising. On 5m/10m a SNIPER ping fires when a pullback bar
//    touches the 9 EMA and still closes above it (once per arming).
import { aggregateMinutes, atr, ema, toWeekly, weekStart, type AggBar } from './indicators';
import { isAfterClose, isWeekday, kst, kstDate, kstMinutes } from './kst';
import type { Bar, MBar } from './naver';

export type DailyEval = {
  asOf: string;
  close: number;
  avgValue: number;
  dEma9: number | null;
  dEma20: number | null;
  dEma50: number | null;
  dAtr: number | null;
  wAsOf: string | null;
  wClose: number | null;
  wEma9: number | null;
  wEma20: number | null;
  wEma50: number | null;
  /** weekly ATR (same period as the daily ATR) */
  wAtr: number | null;
  /** completed weekly closes in a row above the weekly 9 EMA (0 = last week closed below) */
  wAbove: number;
  /** daily 9 EMA one bar earlier, to tell whether it's rising */
  dEma9Prev: number | null;
  dailyOk: boolean;
  weeklyOk: boolean;
  dStack: boolean;
  wStack: boolean;
  confluence: boolean;
};

const stacked = (a: number | null, b: number | null, c: number | null) =>
  a != null && b != null && c != null && a > b && b > c;

export function evaluateDailyWeekly(all: Bar[], atrPeriod = 14, now = new Date()): DailyEval | null {
  const today = kstDate(now);
  const todayDone = !isWeekday(now) || isAfterClose(now);
  const daily = all.filter((b) => b.t < today || (b.t === today && todayDone));
  if (daily.length < 30) return null;

  const dow = kst(now).dow;
  const thisWeekDone = dow === 0 || dow === 6 || (dow === 5 && isAfterClose(now));
  const curWeek = weekStart(today);
  const weekly = toWeekly(daily).filter((w) => w.t < curWeek || thisWeekDone);

  const dc = daily.map((b) => b.c);
  const d9s = ema(dc, 9);
  const d9 = d9s.at(-1) ?? null;
  const d9Prev = d9s.at(-2) ?? null;
  const d20 = ema(dc, 20).at(-1) ?? null;
  const d50 = ema(dc, 50).at(-1) ?? null;
  const dAtr = atr(daily, atrPeriod).at(-1) ?? null;

  const wc = weekly.map((b) => b.c);
  const w9s = ema(wc, 9);
  const w9 = w9s.at(-1) ?? null;
  const wAtr = atr(weekly, atrPeriod).at(-1) ?? null;
  let wAbove = 0;
  for (let i = wc.length - 1; i >= 0; i--) {
    const e = w9s[i];
    if (e == null || wc[i] <= e) break;
    wAbove++;
  }
  const w20 = ema(wc, 20).at(-1) ?? null;
  const w50 = ema(wc, 50).at(-1) ?? null;
  const lw = weekly.at(-1) ?? null;

  const last = daily[daily.length - 1];
  const recent = daily.slice(-20);
  const avgValue = recent.reduce((s, b) => s + b.c * b.v, 0) / recent.length;

  const dailyOk = d9 != null && last.c > d9;
  const weeklyOk = w9 != null && lw != null && lw.c > w9;

  return {
    asOf: last.t,
    close: last.c,
    avgValue,
    dEma9: d9,
    dEma20: d20,
    dEma50: d50,
    dAtr,
    wAsOf: lw?.t ?? null,
    wClose: lw?.c ?? null,
    wEma9: w9,
    wEma20: w20,
    wEma50: w50,
    wAtr,
    wAbove,
    dEma9Prev: d9Prev,
    dailyOk,
    weeklyOk,
    dStack: stacked(d9, d20, d50),
    wStack: stacked(w9, w20, w50),
    confluence: dailyOk && weeklyOk,
  };
}

export type IntradayState = 'idle' | 'armed' | 'triggered';

export type IntradayEvent = {
  kind: 'watch' | 'entry' | 'sniper';
  ts: number;
  end: number;
  close: number;
  low: number;
  ema9: number;
  atr: number | null;
};

export type IntradayEval = {
  state: IntradayState;
  ema9: number | null;
  atr: number | null;
  close: number | null;
  barEnd: number | null;
  events: IntradayEvent[];
};

/**
 * Runs the state machine over today's completed bars. Bars from earlier days are only
 * used to warm up the EMA/ATR; the state resets at each session open.
 */
export function evaluateIntraday(
  bars: AggBar[],
  today: string,
  p: { aboveBars: number; pullbackTolPct: number; atrPeriod: number },
): IntradayEval {
  const e9 = ema(
    bars.map((b) => b.c),
    9,
  );
  const a = atr(bars, p.atrPeriod);
  const tol = p.pullbackTolPct / 100;

  let state: IntradayState = 'idle';
  let run = 0;
  /** a sniper ping already fired since the stock last armed */
  let sniped = false;
  const events: IntradayEvent[] = [];

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const e = e9[i];
    if (e == null || kstDate(b.ts) !== today) continue;
    // 15:20-15:30 is the closing auction (no continuous trading): track state, don't ping.
    const actionable = kstMinutes(b.ts) < 15 * 60 + 20;

    if (state === 'idle') {
      run = b.c > e ? run + 1 : 0;
      if (run >= p.aboveBars) {
        state = 'armed';
        run = 0;
        sniped = false;
        if (actionable) events.push({ kind: 'watch', ts: b.ts, end: b.end, close: b.c, low: b.l, ema9: e, atr: a[i] });
      }
      continue;
    }

    if (b.c < e * (1 - tol)) {
      state = 'idle';
      run = 0;
      sniped = false;
      continue;
    }

    // Sniper: the bar dips to the 9 EMA but still closes above it.
    const touched = b.l <= e * (1 + tol);
    if (touched && b.c > e && !sniped) {
      sniped = true;
      if (actionable) events.push({ kind: 'sniper', ts: b.ts, end: b.end, close: b.c, low: b.l, ema9: e, atr: a[i] });
    }

    if (state === 'armed') {
      if (touched) {
        state = 'triggered';
        run = 0;
        if (actionable) events.push({ kind: 'entry', ts: b.ts, end: b.end, close: b.c, low: b.l, ema9: e, atr: a[i] });
      }
    } else {
      // triggered: wait for price to hold clear above the EMA again before re-arming
      run = b.l > e * (1 + tol) ? run + 1 : 0;
      if (run >= p.aboveBars) {
        state = 'armed';
        run = 0;
        sniped = false;
      }
    }
  }

  const li = bars.length - 1;
  return {
    state,
    ema9: li >= 0 ? e9[li] : null,
    atr: li >= 0 ? a[li] : null,
    close: li >= 0 ? bars[li].c : null,
    barEnd: li >= 0 ? bars[li].end : null,
    events,
  };
}

/** Completed N-minute bars (bar end + small lag has passed). */
export function completedBars(minute: MBar[], tf: number, now = Date.now()) {
  return aggregateMinutes(minute, tf).filter((b) => b.end + 20_000 <= now);
}
