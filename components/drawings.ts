// Chart drawings (horizontal lines, trend lines, rectangles) as a lightweight-charts series primitive.
//
// Points are stored as real time (unix seconds) + price, so a drawing made on one timeframe shows on
// every other. On screen, a time becomes a fractional bar index ("logical"): interpolated between the
// two bars around it, or extrapolated one bar-length per step before the first / after the last bar.
import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  PrimitiveHoveredItem,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';

export type DrawKind = 'hline' | 'trend' | 'rect';
export type Pt = { t: number; p: number };
export type Drawing = { id: number; kind: DrawKind; points: Pt[]; color: string };

export const DRAW_COLORS = ['#f5b942', '#22d3ee', '#ff5fa2', '#e5e7eb'];
const KST = 9 * 3600;

/**
 * Bar start as unix seconds: intraday chart times are KST-shifted seconds; daily/weekly bars are KST
 * dates, anchored at the 09:00 KST open (= 00:00 UTC) so a daily point lands on that day's first 10m bar.
 */
export function barSeconds(time: string | number) {
  return typeof time === 'number' ? time - KST : Date.parse(`${time}T00:00:00Z`) / 1000;
}

const stepOf = (tf: string) => (tf === 'W' ? 7 * 86400 : tf === 'D' ? 86400 : Number(tf) * 60);

/** Real time -> fractional bar index. */
export function timeToLogical(t: number, secs: number[], tf: string) {
  const n = secs.length;
  const step = stepOf(tf);
  if (!n) return null;
  if (t <= secs[0]) return (t - secs[0]) / step;
  if (t >= secs[n - 1]) return n - 1 + (t - secs[n - 1]) / step;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (secs[mid] <= t) lo = mid;
    else hi = mid;
  }
  return lo + (t - secs[lo]) / (secs[hi] - secs[lo]);
}

/** Fractional bar index -> real time (inverse of timeToLogical). */
export function logicalToTime(l: number, secs: number[], tf: string) {
  const n = secs.length;
  const step = stepOf(tf);
  if (!n) return null;
  if (l <= 0) return secs[0] + l * step;
  if (l >= n - 1) return secs[n - 1] + (l - (n - 1)) * step;
  const i = Math.floor(l);
  return secs[i] + (l - i) * (secs[i + 1] - secs[i]);
}

type XY = { x: number; y: number };

function segDist(p: XY, a: XY, b: XY) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const k = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - (a.x + k * dx), p.y - (a.y + k * dy));
}

const fmtPrice = (p: number) => p.toLocaleString('en-US', { maximumFractionDigits: 2 });

export class DrawingsPrimitive implements ISeriesPrimitive<Time> {
  drawings: Drawing[] = [];
  preview: Drawing | null = null;
  selectedId: number | null = null;
  private secs: number[] = [];
  private tf = 'D';
  private chart: IChartApi | null = null;
  private series: ISeriesApi<'Candlestick'> | null = null;
  private requestUpdate: (() => void) | null = null;
  private readonly views: readonly IPrimitivePaneView[];

  constructor() {
    const renderer: IPrimitivePaneRenderer = { draw: (target) => this.draw(target) };
    this.views = [{ zOrder: () => 'top', renderer: () => renderer }];
  }

  attached(p: SeriesAttachedParameter<Time>) {
    this.chart = p.chart as IChartApi;
    this.series = p.series as ISeriesApi<'Candlestick'>;
    this.requestUpdate = p.requestUpdate;
  }
  detached() {
    this.chart = this.series = this.requestUpdate = null;
  }
  paneViews() {
    return this.views;
  }
  update() {
    this.requestUpdate?.();
  }

  setBars(times: (string | number)[], tf: string) {
    this.secs = times.map(barSeconds);
    this.tf = tf;
    this.update();
  }

  /** Screen point -> stored point (null off the chart or before data loads). */
  toPoint(x: number, y: number): Pt | null {
    const l = this.chart?.timeScale().coordinateToLogical(x);
    const p = this.series?.coordinateToPrice(y);
    if (l == null || p == null || !this.secs.length) return null;
    const t = logicalToTime(l, this.secs, this.tf);
    return t == null ? null : { t, p };
  }

  private toXY(pt: Pt): XY | null {
    const l = timeToLogical(pt.t, this.secs, this.tf);
    if (l == null || !this.chart || !this.series) return null;
    const x = this.chart.timeScale().logicalToCoordinate(l as Logical);
    const y = this.series.priceToCoordinate(pt.p);
    return x == null || y == null ? null : { x, y };
  }

  /** Distance in px from a screen point to the drawing (0 inside a rectangle). */
  private distance(d: Drawing, at: XY) {
    if (d.kind === 'hline') {
      const y = this.series?.priceToCoordinate(d.points[0].p);
      return y == null ? Infinity : Math.abs(at.y - y);
    }
    const a = this.toXY(d.points[0]);
    const b = this.toXY(d.points[1]);
    if (!a || !b) return Infinity;
    if (d.kind === 'trend') return segDist(at, a, b);
    const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
    const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    if (at.x >= x0 && at.x <= x1 && at.y >= y0 && at.y <= y1) return 0;
    return Math.min(
      segDist(at, { x: x0, y: y0 }, { x: x1, y: y0 }),
      segDist(at, { x: x0, y: y1 }, { x: x1, y: y1 }),
      segDist(at, { x: x0, y: y0 }, { x: x0, y: y1 }),
      segDist(at, { x: x1, y: y0 }, { x: x1, y: y1 }),
    );
  }

  /** The drawing under a screen point (within 6px), topmost first. */
  pick(x: number, y: number): Drawing | null {
    let best: Drawing | null = null;
    let bestD = 6;
    for (const d of [...this.drawings].reverse()) {
      const dist = this.distance(d, { x, y });
      if (dist <= bestD) {
        best = d;
        bestD = dist;
      }
    }
    return best;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const d = this.pick(x, y);
    return d ? { cursorStyle: 'pointer', externalId: String(d.id), zOrder: 'top' } : null;
  }

  private draw(target: CanvasRenderingTarget2D) {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const all = this.preview ? [...this.drawings, this.preview] : this.drawings;
      for (const d of all) {
        const sel = d.id === this.selectedId;
        const isPreview = d === this.preview;
        ctx.strokeStyle = d.color;
        ctx.fillStyle = d.color;
        ctx.lineWidth = sel ? 2 : 1.5;
        ctx.setLineDash(isPreview ? [5, 4] : []);
        const handles: XY[] = [];

        if (d.kind === 'hline') {
          const y = this.series?.priceToCoordinate(d.points[0].p);
          if (y == null) continue;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(mediaSize.width, y);
          ctx.stroke();
          // price tag at the right edge of the pane
          const label = fmtPrice(d.points[0].p);
          ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
          const w = ctx.measureText(label).width + 8;
          ctx.fillRect(mediaSize.width - w - 2, y - 8, w, 16);
          ctx.fillStyle = '#0b0f17';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, mediaSize.width - w + 2, y);
          if (sel) handles.push({ x: mediaSize.width / 2, y });
        } else {
          const a = this.toXY(d.points[0]);
          const b = this.toXY(d.points[1]);
          if (!a || !b) continue;
          if (d.kind === 'trend') {
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          } else {
            ctx.globalAlpha = 0.14;
            ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
            ctx.globalAlpha = 1;
            ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
          }
          if (sel) handles.push(a, b);
        }

        ctx.setLineDash([]);
        for (const h of handles) {
          ctx.fillStyle = '#0b0f17';
          ctx.fillRect(h.x - 4, h.y - 4, 8, 8);
          ctx.strokeStyle = d.color;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(h.x - 4, h.y - 4, 8, 8);
        }
      }
    });
  }
}
