// Hourly KRX bars from Yahoo Finance, for 1h / 4h chart history.
// Naver only serves ~7 trading days of minutes, so older hourly candles come from here
// (Yahoo keeps ~2 years of 60m bars). Recent days are still built from our own minute bars.
import type { MBar } from './naver';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const TTL = 6 * 3600_000;
const cache = new Map<string, { at: number; bars: MBar[] }>();

/** ~2 years of hourly bars (bar start, unix ms). Cached for 6 hours; [] if Yahoo is unavailable. */
export async function fetchHourlyHistory(code: string, market: string | null): Promise<MBar[]> {
  const symbol =
    code === 'KOSPI' ? '^KS11' : code === 'KOSDAQ' ? '^KQ11' : `${code}.${market === 'KOSDAQ' ? 'KQ' : 'KS'}`;
  const hit = cache.get(symbol);
  if (hit && Date.now() - hit.at < TTL) return hit.bars;
  try {
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=60m&range=730d`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(10_000),
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const r = (await res.json())?.chart?.result?.[0];
    const t: number[] = r?.timestamp ?? [];
    const qt = r?.indicators?.quote?.[0] ?? {};
    const bars: MBar[] = [];
    t.forEach((sec, i) => {
      const [o, h, l, c] = [qt.open?.[i], qt.high?.[i], qt.low?.[i], qt.close?.[i]];
      if (!(c > 0) || !(o > 0)) return;
      // snap to the hour (the live bar is stamped with the latest trade time)
      bars.push({ ts: Math.floor(sec / 3600) * 3600_000, o, h, l, c, v: qt.volume?.[i] ?? 0 });
    });
    cache.set(symbol, { at: Date.now(), bars });
    return bars;
  } catch {
    return hit?.bars ?? [];
  }
}
