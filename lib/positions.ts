import type { Settings } from './settings';
import { roundUpTick } from './sizing';
import type { Position } from './types';

/** Trading costs as fractions of trade value. */
export type Fees = {
  /** commission on each side (buy and sell) */
  commission: number;
  /** tax on the sell only */
  sellTax: number;
};

export const feesOf = (s?: Pick<Settings, 'commissionPct' | 'sellTaxPct'> | null): Fees => ({
  commission: (s?.commissionPct ?? 0.06) / 100,
  sellTax: (s?.sellTaxPct ?? 0.2) / 100,
});

/**
 * Lowest sell price (on a valid tick) that covers the buy commission, the sell commission and
 * the sell tax: entry x (1 + c) = BE x (1 - c - tax).
 */
export function breakEven(entry: number, f: Fees) {
  return roundUpTick((entry * (1 + f.commission)) / (1 - f.commission - f.sellTax));
}

export type PositionStats = {
  /** price used: exit price when closed, else live */
  mark: number | null;
  /** P&L after fees (for an open position: as if sold at the mark now) */
  pnlKrw: number | null;
  /** net P&L as % of the cost (entry x shares) */
  pnlPct: number | null;
  /** net P&L in multiples of the initial risk */
  r: number | null;
  /** buy commission + sell commission + sell tax (sell side at the mark) */
  feesKrw: number | null;
  /** sell price at which the trade is flat after all fees */
  breakEven: number;
  /** 'stop' / 'target' once the mark has crossed one of them (open positions only) */
  hit: 'stop' | 'target' | null;
  riskKrw: number | null;
};

export function positionStats(p: Position, live: number | null | undefined, fees: Fees): PositionStats {
  const mark = p.closed_at ? p.exit_price : (live ?? p.price);
  const risk0 = p.initial_stop ?? p.stop;
  const perShareRisk = risk0 != null ? p.entry - risk0 : null;
  const cost = p.entry * p.shares;
  const feesKrw = mark != null ? cost * fees.commission + mark * p.shares * (fees.commission + fees.sellTax) : null;
  const pnlKrw = mark != null && feesKrw != null ? (mark - p.entry) * p.shares - feesKrw : null;
  return {
    mark,
    pnlKrw,
    pnlPct: pnlKrw != null ? (pnlKrw / cost) * 100 : null,
    r: pnlKrw != null && perShareRisk && perShareRisk > 0 ? pnlKrw / (perShareRisk * p.shares) : null,
    feesKrw,
    breakEven: breakEven(p.entry, fees),
    hit:
      p.closed_at || mark == null
        ? null
        : p.stop != null && mark <= p.stop
          ? 'stop'
          : p.target != null && mark >= p.target
            ? 'target'
            : null,
    // what's still at risk to the current stop, fees included (negative = locked-in profit)
    riskKrw:
      p.stop != null ? (p.entry - p.stop) * p.shares + cost * fees.commission + p.stop * p.shares * (fees.commission + fees.sellTax) : null,
  };
}
