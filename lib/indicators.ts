import type { Bar, MBar } from './naver';

type HLC = { h: number; l: number; c: number };

/** EMA seeded with an SMA of the first `period` values. */
export function ema(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = 0;
  for (let i = 0; i < period; i++) prev += values[i];
  prev /= period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Simple moving average (null until `period` values are available). */
export function sma(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Wilder's ATR (same smoothing as TradingView / IBKR). */
export function atr(bars: HLC[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(bars.length).fill(null);
  if (bars.length < period) return out;
  const tr = bars.map((b, i) =>
    i === 0
      ? b.h - b.l
      : Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c)),
  );
  let prev = 0;
  for (let i = 0; i < period; i++) prev += tr[i];
  prev /= period;
  out[period - 1] = prev;
  for (let i = period; i < bars.length; i++) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

/** Monday of the week containing `ymd`. */
export function weekStart(ymd: string) {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}

export function toWeekly(daily: Bar[]): Bar[] {
  const out: Bar[] = [];
  for (const b of daily) {
    const w = weekStart(b.t);
    const cur = out[out.length - 1];
    if (cur && cur.t === w) {
      cur.h = Math.max(cur.h, b.h);
      cur.l = Math.min(cur.l, b.l);
      cur.c = b.c;
      cur.v += b.v;
    } else {
      out.push({ ...b, t: w });
    }
  }
  return out;
}

export type AggBar = MBar & { end: number };

/** Build N-minute bars aligned to the 09:00 KST open. */
export function aggregateMinutes(bars: MBar[], n: number): AggBar[] {
  const KST = 9 * 3600_000;
  const out: AggBar[] = [];
  for (const b of bars) {
    const local = b.ts + KST;
    const dayStart = Math.floor(local / 86_400_000) * 86_400_000;
    const minuteOfDay = Math.floor((local - dayStart) / 60_000);
    const bucket = Math.floor((minuteOfDay - 540) / n);
    const ts = dayStart + (540 + bucket * n) * 60_000 - KST;
    const cur = out[out.length - 1];
    if (cur && cur.ts === ts) {
      cur.h = Math.max(cur.h, b.h);
      cur.l = Math.min(cur.l, b.l);
      cur.c = b.c;
      cur.v += b.v;
    } else {
      out.push({ ...b, ts, end: ts + n * 60_000 });
    }
  }
  return out;
}
