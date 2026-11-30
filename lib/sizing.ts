// KRX tick sizes (unified KOSPI/KOSDAQ table, 2023+).
export function tickSize(price: number) {
  if (price < 2_000) return 1;
  if (price < 5_000) return 5;
  if (price < 20_000) return 10;
  if (price < 50_000) return 50;
  if (price < 200_000) return 100;
  if (price < 500_000) return 500;
  return 1_000;
}

export const roundDownTick = (p: number) => Math.floor(p / tickSize(p)) * tickSize(p);
export const roundUpTick = (p: number) => Math.ceil(p / tickSize(p)) * tickSize(p);

export type Sizing = {
  entry: number;
  stop: number;
  stopDist: number;
  shares: number;
  riskKrw: number;
  targetRiskKrw: number;
  positionKrw: number;
  capped: boolean;
  /** Take-profit at rr x the stop distance, rounded down to a valid tick. */
  target: number;
  rr: number;
  rewardKrw: number;
};

/** Take-profit price rr x risk above entry (rounded down so it sits on a tick). */
export const takeProfit = (entry: number, stop: number, rr = 3) => roundDownTick(entry + (entry - stop) * rr);

/** 1%-risk sizing with stop = entry - atrMult x ATR, rounded down to a valid tick. */
export function sizePosition(p: {
  entry: number;
  atr: number;
  equityKrw: number;
  riskPct: number;
  atrMult: number;
  rr?: number;
}): Sizing | null {
  if (!(p.entry > 0) || !(p.atr > 0) || !(p.equityKrw > 0)) return null;
  const stop = roundDownTick(p.entry - p.atr * p.atrMult);
  const perShare = p.entry - stop;
  if (perShare <= 0 || stop <= 0) return null;
  const targetRiskKrw = (p.equityKrw * p.riskPct) / 100;
  let shares = Math.floor(targetRiskKrw / perShare);
  const maxShares = Math.floor(p.equityKrw / p.entry);
  const capped = shares > maxShares;
  if (capped) shares = maxShares;
  const rr = p.rr ?? 3;
  const target = takeProfit(p.entry, stop, rr);
  return {
    entry: p.entry,
    stop,
    stopDist: perShare,
    shares,
    riskKrw: shares * perShare,
    targetRiskKrw,
    positionKrw: shares * p.entry,
    capped,
    target,
    rr,
    rewardKrw: shares * (target - p.entry),
  };
}
