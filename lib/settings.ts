export type Settings = {
  /** Account size in KRW (you convert from USD yourself). */
  equityKrw: number;
  /** % of equity risked per trade. */
  riskPct: number;
  /** Stop = entry - atrMult x ATR(atrPeriod) of the entry timeframe (10m). */
  atrMult: number;
  /** Hybrid stop: enter on the 10m, stop = entry - atrMultDaily x daily ATR (last completed day). */
  atrMultDaily: number;
  atrPeriod: number;
  /** Entry chart timeframes in minutes to scan (5 and/or 10). */
  entryTimeframes: number[];
  /** Consecutive closes above the 9 EMA before a stock is "armed" (watch ping). */
  aboveBars: number;
  /** How close (%) the low must come to the 9 EMA to count as a pullback; also the invalidation buffer. */
  pullbackTolPct: number;
  /** Liquidity filter: 20-day average daily traded value (KRW). */
  minAvgValueKrw: number;
  minPrice: number;
  markets: ('KOSPI' | 'KOSDAQ')[];
  /** Also require 9 > 20 > 50 EMA on the daily. */
  requireEmaStack: boolean;
  /** D+W setup filter (also decides which setups can alert). Fundamentals tier or better: 3 = all. */
  setupMaxTier: 1 | 2 | 3;
  /** D+W setup filter: allowed cap labels. */
  setupCaps: ('large' | 'mid' | 'small' | 'dog')[];
  /** Sniper: max completed weekly closes in a row above the weekly 9 EMA (a fresh turn). */
  sniperMaxWeeks: number;
  /** Sniper: price at most this many weekly ATRs above the weekly 9 EMA. */
  sniperWeeklyAtr: number;
  /** Sniper: daily close at most this many daily ATRs above the daily 9 EMA. */
  sniperDailyAtr: number;
  /** Broker commission, % of trade value, charged on both the buy and the sell (IBKR Korea tier I: 0.06%). */
  commissionPct: number;
  /** Minimum commission per order, KRW (IBKR Korea tier I: 4,000). */
  minCommissionKrw: number;
  /** Tax on sells, % of trade value (2026: 0.20% on KOSPI incl. rural tax, and on KOSDAQ). */
  sellTaxPct: number;
};

export const DEFAULT_SETTINGS: Settings = {
  equityKrw: 100_000_000,
  riskPct: 1,
  atrMult: 2,
  atrMultDaily: 1,
  atrPeriod: 14,
  entryTimeframes: [10],
  aboveBars: 2,
  pullbackTolPct: 0.15,
  minAvgValueKrw: 3_000_000_000,
  minPrice: 1000,
  markets: ['KOSPI'],
  requireEmaStack: false,
  setupMaxTier: 3,
  setupCaps: ['large', 'mid', 'small', 'dog'],
  sniperMaxWeeks: 2,
  sniperWeeklyAtr: 1,
  sniperDailyAtr: 1,
  commissionPct: 0.06,
  sellTaxPct: 0.2,
  minCommissionKrw: 4000,
};

export async function getSettings(): Promise<Settings> {
  const { q } = await import('./db');
  const rows = await q<{ value: Partial<Settings> }>(`select value from settings where key = 'app'`);
  return { ...DEFAULT_SETTINGS, ...(rows[0]?.value ?? {}) };
}

export async function saveSettings(s: Partial<Settings>) {
  const { q } = await import('./db');
  const merged = { ...(await getSettings()), ...s };
  await q(
    `insert into settings (key, value) values ('app', $1)
     on conflict (key) do update set value = excluded.value`,
    [JSON.stringify(merged)],
  );
  return merged;
}
