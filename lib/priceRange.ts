// 52-week high / low (from stored daily bars) and the all-time high (from Naver's monthly history).
import { addDays, kstDate } from './kst';
import { fetchMonthlyBars, type Bar } from './naver';
import type { PriceRange } from './types';

const ATH_TTL = 12 * 3600_000;
type AthHit = { high: number; date: string } | null;
// kept on globalThis so dev hot reloads don't drop it
const athCache: Map<string, { at: number; v: AthHit }> = ((globalThis as any).__athCache ??= new Map());

/** Highest monthly high over the whole listed history (adjusted prices). Cached 12h per stock. */
async function allTimeHigh(code: string): Promise<AthHit> {
  const hit = athCache.get(code);
  if (hit && Date.now() - hit.at < ATH_TTL) return hit.v;
  let v: AthHit = null;
  try {
    const bars = await fetchMonthlyBars(code);
    for (const b of bars) if (!v || b.h > v.high) v = { high: b.h, date: b.t.slice(0, 7) };
  } catch {
    if (hit) return hit.v; // keep the stale value over nothing
  }
  athCache.set(code, { at: Date.now(), v });
  return v;
}

export async function priceRange(code: string, daily: Bar[]): Promise<PriceRange> {
  const from = addDays(kstDate(), -365);
  let hi: Bar | null = null;
  let lo: Bar | null = null;
  for (const b of daily) {
    if (b.t < from) continue;
    if (!hi || b.h > hi.h) hi = b;
    if (!lo || b.l < lo.l) lo = b;
  }
  const ath = await allTimeHigh(code);
  // The daily bars can be newer than the monthly snapshot, so a fresh high counts too.
  const athTop = ath && (!hi || ath.high >= hi.h) ? { price: ath.high, date: ath.date } : hi ? { price: hi.h, date: hi.t } : null;
  return {
    high52: hi ? { price: hi.h, date: hi.t } : null,
    low52: lo ? { price: lo.l, date: lo.t } : null,
    ath: athTop,
  };
}
