import type { Position } from './types';

export type PositionStats = {
  /** price used: exit price when closed, else live */
  mark: number | null;
  pnlKrw: number | null;
  pnlPct: number | null;
  /** P&L in multiples of the initial risk */
  r: number | null;
  /** 'stop' / 'target' once the mark has crossed one of them (open positions only) */
  hit: 'stop' | 'target' | null;
  riskKrw: number | null;
};

export function positionStats(p: Position, live?: number | null): PositionStats {
  const mark = p.closed_at ? p.exit_price : (live ?? p.price);
  const risk0 = p.initial_stop ?? p.stop;
  const perShareRisk = risk0 != null ? p.entry - risk0 : null;
  const pnlKrw = mark != null ? (mark - p.entry) * p.shares : null;
  return {
    mark,
    pnlKrw,
    pnlPct: mark != null ? ((mark - p.entry) / p.entry) * 100 : null,
    r: mark != null && perShareRisk && perShareRisk > 0 ? (mark - p.entry) / perShareRisk : null,
    hit:
      p.closed_at || mark == null
        ? null
        : p.stop != null && mark <= p.stop
          ? 'stop'
          : p.target != null && mark >= p.target
            ? 'target'
            : null,
    // what's still at risk to the current stop (negative = locked-in profit)
    riskKrw: p.stop != null ? (p.entry - p.stop) * p.shares : null,
  };
}
