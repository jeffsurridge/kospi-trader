import type { Settings } from './settings';
import { roundUpTick } from './sizing';
import type { Position } from './types';

/** Trading costs as fractions of trade value. */
export type Fees = {
  /** commission on each side (buy and sell) */
  commission: number;
  /** tax on the sell only */
  sellTax: number;
  /** minimum commission per order, KRW */
  minCommission: number;
};

export const feesOf = (s?: Pick<Settings, 'commissionPct' | 'sellTaxPct' | 'minCommissionKrw'> | null): Fees => ({
  commission: (s?.commissionPct ?? 0.06) / 100,
  sellTax: (s?.sellTaxPct ?? 0.2) / 100,
  minCommission: s?.minCommissionKrw ?? 4000,
});

/** Commission on one order of this value: the % rate, but never below the per-order minimum. */
export const commissionKrw = (value: number, f: Fees) => Math.max(f.minCommission, value * f.commission);

/**
 * Lowest sell price (on a valid tick) at which selling `shares` covers the buy commission, the sell
 * commission and the sell tax. Net proceeds n*P*(1-tax) - max(min, c*n*P) must reach the cost
 * n*entry + buy commission, so P has to clear both the minimum-commission and the % case.
 */
export function breakEven(entry: number, shares: number, f: Fees) {
  const n = Math.max(1, shares);
  const need = n * entry + commissionKrw(n * entry, f);
  return roundUpTick(Math.max((need + f.minCommission) / (n * (1 - f.sellTax)), need / (n * (1 - f.commission - f.sellTax))));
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
  // buy commission + sell commission (each at least the per-order minimum) + sell tax
  const sideFees = (sell: number) =>
    commissionKrw(cost, fees) + commissionKrw(sell * p.shares, fees) + sell * p.shares * fees.sellTax;
  const feesKrw = mark != null ? sideFees(mark) : null;
  const pnlKrw = mark != null && feesKrw != null ? (mark - p.entry) * p.shares - feesKrw : null;
  return {
    mark,
    pnlKrw,
    pnlPct: pnlKrw != null ? (pnlKrw / cost) * 100 : null,
    r: pnlKrw != null && perShareRisk && perShareRisk > 0 ? pnlKrw / (perShareRisk * p.shares) : null,
    feesKrw,
    breakEven: breakEven(p.entry, p.shares, fees),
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
      p.stop != null ? (p.entry - p.stop) * p.shares + sideFees(p.stop) : null,
  };
}
