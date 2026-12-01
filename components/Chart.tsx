'use client';

import { useEffect, useRef, useState } from 'react';
import {
  BaselineSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type Time,
} from 'lightweight-charts';
import { atr, weekStart } from '@/lib/indicators';
import { breakEven, feesOf, type Fees } from '@/lib/positions';
import { roundDownTick, takeProfit, tickSize } from '@/lib/sizing';
import { DRAW_COLORS, DrawingsPrimitive, type DrawKind, type Drawing, type Pt } from './drawings';

type Tool = 'select' | DrawKind;

const TOOL_ICONS: { tool: Tool; title: string; icon: React.ReactNode }[] = [
  { tool: 'select', title: 'Select (click a drawing, then Delete to remove it)', icon: <path d="M5 3l13 8-6 1.5L9 19z" /> },
  { tool: 'hline', title: 'Horizontal line', icon: <path d="M3 12h18M7 12h0" /> },
  { tool: 'trend', title: 'Trend line (2 clicks)', icon: <><path d="M5 19L19 5" /><circle cx="5" cy="19" r="2" /><circle cx="19" cy="5" r="2" /></> },
  { tool: 'rect', title: 'Rectangle / zone (2 clicks)', icon: <rect x="4" y="7" width="16" height="10" rx="1" /> },
];
const svg = (children: React.ReactNode) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
);
import { chartTime, kstDate } from '@/lib/kst';
import type { Position, Quote, Tf } from '@/lib/types';

type ApiBar = { time: string | number; o: number; h: number; l: number; c: number; v: number };

type ZoneSeries = { series: ISeriesApi<'Baseline'>; price: number; pos: number };

/** How many bars past the last candle the position zones reach. */
const ZONE_EXTEND: Record<string, number> = { '1': 60, '5': 24, '10': 15, '60': 10, '240': 8, D: 10, W: 6 };

/** The next n bar times after `last`, skipping nights and weekends (KST session 09:00-15:30). */
function futureTimes(last: string | number, tf: string, n: number): (string | number)[] {
  const out: (string | number)[] = [];
  if (tf === 'D' || tf === 'W') {
    let d = new Date(`${last}T00:00:00Z`);
    while (out.length < n) {
      d = new Date(d.getTime() + (tf === 'W' ? 7 : 1) * 86_400_000);
      const dow = d.getUTCDay();
      if (tf === 'W' || (dow >= 1 && dow <= 5)) out.push(d.toISOString().slice(0, 10));
    }
    return out;
  }
  // intraday times are seconds shifted to KST wall-clock, so UTC getters read KST
  const step = Number(tf) * 60;
  let t = last as number;
  while (out.length < n) {
    t += step;
    const d = new Date(t * 1000);
    const min = d.getUTCHours() * 60 + d.getUTCMinutes();
    if (min >= 15 * 60 + 30 || min < 9 * 60 || d.getUTCDay() === 0 || d.getUTCDay() === 6) {
      // jump to 09:00 on the next weekday
      const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + (min < 9 * 60 ? 0 : 1), 9));
      while (next.getUTCDay() === 0 || next.getUTCDay() === 6) next.setUTCDate(next.getUTCDate() + 1);
      t = next.getTime() / 1000;
    }
    out.push(t);
  }
  return out;
}

const LOG_PREF = 'kospi-trader:log-scale';

const UP = '#22c55e';
const DOWN = '#ef4444';

type Ohlc = { open: number; high: number; low: number; close: number };

const won = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
const fmtVol = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : `${n}`;

/** Writes the O/H/L/C readout straight into the DOM (it changes on every mouse move). */
function renderOhlc(box: HTMLDivElement | null, bar: Ohlc | null, prevClose: number | null, volume: number | null) {
  if (!box) return;
  if (!bar) {
    box.replaceChildren();
    return;
  }
  const cls = bar.close >= bar.open ? 'up' : 'down';
  const parts: [string, string, string?][] = [
    ['O', won(bar.open), cls],
    ['H', won(bar.high), cls],
    ['L', won(bar.low), cls],
    ['C', won(bar.close), cls],
  ];
  if (prevClose) {
    const ch = bar.close - prevClose;
    const pct = (ch / prevClose) * 100;
    parts.push(['', `${ch >= 0 ? '+' : ''}${won(ch)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`, ch >= 0 ? 'up' : 'down']);
  }
  if (volume != null) parts.push(['Vol', fmtVol(volume)]);
  box.replaceChildren(
    ...parts.map(([k, v, c]) => {
      const s = document.createElement('span');
      if (k) {
        const label = document.createElement('b');
        label.textContent = k;
        s.append(label, ' ');
      }
      const val = document.createElement('span');
      val.textContent = v;
      if (c) val.className = c;
      s.append(val);
      return s;
    }),
  );
}

export default function Chart(props: {
  code: string;
  tf: Tf;
  livePrice: number | null;
  quote?: Quote;
  /** open positions in this stock: drawn as entry / stop / target zones */
  positions?: Position[];
  /** for the break-even line */
  fees?: Fees;
  /** stop = entry - atrMult x daily ATR(atrPeriod) for the daily SL/TP lines */
  atrMult?: number;
  atrPeriod?: number;
  /** show each position's own SL/TP (zones + lines) */
  showPosLevels?: boolean;
  /** also show an SL/TP sized on the daily ATR */
  showDailyLevels?: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const ohlcBox = useRef<HTMLDivElement>(null);
  /** true while the mouse is over a candle (then live ticks don't overwrite the readout) */
  const hovering = useRef(false);
  /** shows the latest candle in the readout */
  const showLast = useRef<() => void>(() => {});
  const chartRef = useRef<IChartApi | null>(null);
  const candles = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const lastBar = useRef<ApiBar | null>(null);
  const barTimes = useRef<(string | number)[]>([]);
  const overlays = useRef<{
    chart: IChartApi;
    posKey: string;
    lastTime: string | number;
    zones: ZoneSeries[];
    lines: IPriceLine[];
  } | null>(null);
  const [loadedTick, setLoadedTick] = useState(0);
  /** completed daily ATR by date (for the daily SL/TP lines) */
  const [dailyAtr, setDailyAtr] = useState<{ t: string; atr: number }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // ---- log price scale (remembered across reloads, applies to every stock and timeframe)
  const [logScale, setLogScale] = useState(false);
  useEffect(() => {
    try {
      setLogScale(localStorage.getItem(LOG_PREF) === 'on');
    } catch {}
  }, []);
  const toggleLog = () =>
    setLogScale((v) => {
      try {
        localStorage.setItem(LOG_PREF, v ? 'off' : 'on');
      } catch {}
      return !v;
    });

  // ---- drawings (saved per stock, shown on every timeframe)
  const prim = useRef<DrawingsPrimitive | null>(null);
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [tool, setToolState] = useState<Tool>('select');
  const [color, setColor] = useState(DRAW_COLORS[0]);
  /** first click of a two-click drawing */
  const pending = useRef<Pt | null>(null);
  const live = useRef({ tool, color, drawings, code: props.code });
  live.current = { tool, color, drawings, code: props.code };

  const setTool = (t: Tool) => {
    pending.current = null;
    if (prim.current) {
      prim.current.preview = null;
      prim.current.update();
    }
    setToolState(t);
    if (t !== 'select') setSelectedId(null);
  };

  useEffect(() => {
    let off = false;
    setDrawings([]);
    setSelectedId(null);
    fetch(`/api/drawings?code=${props.code}`)
      .then((r) => r.json())
      .then((r) => !off && setDrawings(r.drawings ?? []))
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [props.code]);

  useEffect(() => {
    const p = prim.current;
    if (!p) return;
    p.drawings = drawings;
    p.selectedId = selectedId;
    p.update();
  }, [drawings, selectedId, loadedTick]);

  const saveDrawing = async (kind: DrawKind, points: Pt[]) => {
    const code = live.current.code;
    const r = await fetch('/api/drawings', {
      method: 'POST',
      body: JSON.stringify({ code, kind, points, color: live.current.color }),
    }).then((r) => r.json());
    if (r.drawing && live.current.code === code) setDrawings((d) => [...d, r.drawing]);
  };

  const deleteDrawing = async (id: number) => {
    setDrawings((d) => d.filter((x) => x.id !== id));
    setSelectedId(null);
    await fetch(`/api/drawings?id=${id}`, { method: 'DELETE' });
  };

  const clearDrawings = async () => {
    if (!drawings.length || !confirm(`Delete all ${drawings.length} drawings on ${props.code}?`)) return;
    setDrawings([]);
    setSelectedId(null);
    await fetch(`/api/drawings?code=${props.code}&all=1`, { method: 'DELETE' });
  };

  const pickColor = (c: string) => {
    setColor(c);
    if (selectedId == null) return;
    setDrawings((d) => d.map((x) => (x.id === selectedId ? { ...x, color: c } : x)));
    fetch('/api/drawings', { method: 'PATCH', body: JSON.stringify({ id: selectedId, color: c }) });
  };

  /** Chart click (subscribed once per chart; reads the latest state through refs). */
  const onChartClick = useRef<(x: number, y: number) => void>(() => {});
  onChartClick.current = (x, y) => {
    const p = prim.current;
    if (!p) return;
    const t = live.current.tool;
    if (t === 'select') {
      setSelectedId(p.pick(x, y)?.id ?? null);
      return;
    }
    const pt = p.toPoint(x, y);
    if (!pt) return;
    if (t === 'hline') {
      pt.p = Math.round(pt.p / tickSize(pt.p)) * tickSize(pt.p);
      saveDrawing('hline', [pt]);
      setTool('select');
      return;
    }
    if (!pending.current) {
      pending.current = pt;
      p.preview = { id: -1, kind: t, points: [pt, pt], color: live.current.color };
      p.update();
      return;
    }
    saveDrawing(t, [pending.current, pt]);
    setTool('select');
  };

  /** Mouse move: preview the drawing being made. */
  const onChartMove = useRef<(x: number | null, y: number | null) => void>(() => {});
  onChartMove.current = (x, y) => {
    const p = prim.current;
    const t = live.current.tool;
    if (!p || t === 'select') return;
    const pt = x != null && y != null ? p.toPoint(x, y) : null;
    if (t === 'hline') p.preview = pt ? { id: -1, kind: 'hline', points: [pt], color: live.current.color } : null;
    else if (pending.current && pt) p.preview = { id: -1, kind: t, points: [pending.current, pt], color: live.current.color };
    p.update();
  };

  // Esc cancels / deselects; Delete or Backspace removes the selected drawing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (e.key === 'Escape') {
        setTool('select');
        setSelectedId(null);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId != null) {
        e.preventDefault();
        deleteDrawing(selectedId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  useEffect(() => {
    if (!el.current) return;
    const intraday = props.tf !== 'D' && props.tf !== 'W';
    const css = getComputedStyle(document.documentElement);
    const chart: IChartApi = createChart(el.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: css.getPropertyValue('--muted').trim() || '#8b95a5',
        fontFamily: 'ui-sans-serif, system-ui, sans-serif',
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: 'rgba(140,150,170,0.08)' },
        horzLines: { color: 'rgba(140,150,170,0.08)' },
      },
      // candles use the top ~80%, volume sits in the bottom strip below them
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.06, bottom: 0.2 } },
      timeScale: { borderVisible: false, timeVisible: intraday, secondsVisible: false, rightOffset: 4 },
      crosshair: { mode: CrosshairMode.Normal },
    });

    const c = chart.addSeries(CandlestickSeries, {
      upColor: UP,
      downColor: DOWN,
      wickUpColor: UP,
      wickDownColor: DOWN,
      borderVisible: false,
    });
    const vol = chart.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol' });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    const lineOpts = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
    const e9 = chart.addSeries(LineSeries, { ...lineOpts, color: '#f5b942', lineWidth: 2 });
    const e20 = chart.addSeries(LineSeries, { ...lineOpts, color: '#4aa8ff', lineWidth: 1 });
    const e50 = chart.addSeries(LineSeries, { ...lineOpts, color: '#b07cff', lineWidth: 1 });
    candles.current = c;
    chartRef.current = chart;

    const drawLayer = new DrawingsPrimitive();
    drawLayer.drawings = live.current.drawings;
    c.attachPrimitive(drawLayer);
    prim.current = drawLayer;

    // Clicks straight from the DOM (the chart's own click event can lag the cursor and drops a quick
    // second click as a double-click). A press that moves more than a few px is a pan, not a click.
    const node = el.current;
    const toPane = (e: MouseEvent) => {
      const r = node.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      return x >= 0 && y >= 0 && x <= chart.timeScale().width() && y <= chart.paneSize(0).height ? { x, y } : null;
    };
    let down: { x: number; y: number } | null = null;
    const onDown = (e: MouseEvent) => {
      down = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
    };
    const onUp = (e: MouseEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      down = null;
      const p = toPane(e);
      if (p) onChartClick.current(p.x, p.y);
    };
    const onMove = (e: MouseEvent) => {
      const p = toPane(e);
      onChartMove.current(p?.x ?? null, p?.y ?? null);
    };
    const onLeave = () => onChartMove.current(null, null);
    node.addEventListener('mousedown', onDown, true);
    node.addEventListener('mouseup', onUp, true);
    node.addEventListener('mousemove', onMove, true);
    node.addEventListener('mouseleave', onLeave);

    // O/H/L/C readout: the candle under the cursor, else the latest one.
    const volumes = new Map<string | number, number>();
    const indexByTime = new Map<string | number, number>();
    const showAt = (i: number | undefined) => {
      if (i == null) return false;
      const data = c.data();
      const bar = data[i];
      if (!bar || !('open' in bar)) return false;
      const prev = data[i - 1];
      const key = bar.time as string | number;
      renderOhlc(ohlcBox.current, bar, prev && 'close' in prev ? prev.close : null, volumes.get(key) ?? null);
      return true;
    };
    showLast.current = () => {
      if (!hovering.current) showAt(c.data().length - 1);
    };
    chart.subscribeCrosshairMove((param) => {
      // param.time is the hovered bar's time (undefined off the chart or past the last candle)
      const i = param.point && param.time != null ? indexByTime.get(param.time as string | number) : undefined;
      hovering.current = showAt(i);
      if (!hovering.current) showAt(c.data().length - 1);
    });

    let cancelled = false;
    let first = true;
    const load = async () => {
      try {
        const r = await fetch(`/api/bars?code=${props.code}&tf=${props.tf}`).then((r) => r.json());
        if (cancelled) return;
        if (r.error) throw new Error(r.error);
        const bars: ApiBar[] = r.bars;
        c.setData(bars.map((b) => ({ time: b.time as Time, open: b.o, high: b.h, low: b.l, close: b.c })));
        vol.setData(
          bars.map((b) => ({
            time: b.time as Time,
            value: b.v,
            color: b.c >= b.o ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)',
          })),
        );
        e9.setData(r.ema9);
        e20.setData(r.ema20);
        e50.setData(r.ema50);
        lastBar.current = bars.at(-1) ?? null;
        barTimes.current = bars.map((b) => b.time);
        drawLayer.setBars(barTimes.current, props.tf);
        volumes.clear();
        indexByTime.clear();
        bars.forEach((b, i) => {
          volumes.set(b.time, b.v);
          indexByTime.set(b.time, i);
        });
        showLast.current();
        setLoadedTick((t) => t + 1);
        if (first && bars.length) {
          const show = intraday ? 120 : props.tf === 'D' ? 130 : 80;
          chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, bars.length - show), to: bars.length + 3 });
          first = false;
        }
        setError(null);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load chart');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    setLoading(true);
    load();
    const t = setInterval(load, intraday ? 30_000 : 300_000);

    return () => {
      cancelled = true;
      clearInterval(t);
      candles.current = null;
      chartRef.current = null;
      barTimes.current = [];
      overlays.current = null;
      prim.current = null;
      pending.current = null;
      node.removeEventListener('mousedown', onDown, true);
      node.removeEventListener('mouseup', onUp, true);
      node.removeEventListener('mousemove', onMove, true);
      node.removeEventListener('mouseleave', onLeave);
      chart.remove();
    };
  }, [props.code, props.tf]);

  // Log or normal price scale (re-applied when the chart is rebuilt for a new stock / timeframe).
  useEffect(() => {
    chartRef.current
      ?.priceScale('right')
      .applyOptions({ mode: logScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal });
  }, [logScale, props.code, props.tf]);

  // Daily ATR history, so a position's daily stop uses the ATR of the last full day before it was opened.
  const period = props.atrPeriod ?? 14;
  useEffect(() => {
    let off = false;
    setDailyAtr([]);
    fetch(`/api/bars?code=${props.code}&tf=D`)
      .then((r) => r.json())
      .then((r) => {
        if (off || !Array.isArray(r.bars)) return;
        const bars = r.bars as ApiBar[];
        const a = atr(bars, period);
        setDailyAtr(bars.flatMap((b, i) => (a[i] != null ? [{ t: String(b.time), atr: a[i]! }] : [])));
      })
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [props.code, period]);

  // Position overlays: shaded reward (entry -> target) and risk (entry -> stop) zones from the bar the
  // position was opened on to a few bars into the future (like TradingView's long-position tool), plus
  // labelled price lines for entry / SL / TP. Kept across the 30s data refreshes and only redrawn when
  // the positions change, so the view doesn't jump.
  useEffect(() => {
    const chart = chartRef.current;
    const c = candles.current;
    const times = barTimes.current;
    if (!chart || !c || !times.length) return;
    const fees = props.fees ?? feesOf(null);
    const showPos = props.showPosLevels ?? true;
    const showDaily = !!props.showDailyLevels;
    // daily-ATR stop / 3R target per position (ATR of the last full day before the entry)
    const daily = (props.positions ?? []).map((p) => {
      const day = kstDate(new Date(p.opened_at).getTime());
      const a = [...dailyAtr].reverse().find((x) => x.t < day)?.atr ?? dailyAtr.at(-1)?.atr;
      if (!showDaily || !a) return null;
      const stop = roundDownTick(p.entry - a * (props.atrMult ?? 2));
      return stop > 0 && stop < p.entry ? { stop, target: takeProfit(p.entry, stop) } : null;
    });
    const posKey = JSON.stringify([
      fees,
      showPos,
      daily,
      (props.positions ?? []).map((p) => [p.id, p.entry, p.shares, p.stop, p.target, p.opened_at]),
    ]);
    const prev = overlays.current;
    if (prev && prev.chart === chart && prev.posKey === posKey && prev.lastTime === times.at(-1)) return;

    // what to draw: for each position, the bar times its zone covers
    const future = futureTimes(times.at(-1)!, props.tf, ZONE_EXTEND[props.tf] ?? 15);
    const spans = (props.positions ?? []).map((p) => {
      const opened = new Date(p.opened_at).getTime();
      const start: string | number =
        props.tf === 'D' ? kstDate(opened) : props.tf === 'W' ? weekStart(kstDate(opened)) : chartTime(opened) - Number(props.tf) * 60;
      let i = times.findIndex((t) => t >= start);
      if (i < 0) i = times.length - 1;
      return [...times.slice(i), ...future];
    });

    if (prev && prev.chart === chart && prev.posKey === posKey) {
      // same positions, new bar: just slide the zones along
      prev.zones.forEach((z) => z.series.setData(spans[z.pos].map((t) => ({ time: t as Time, value: z.price }))));
      prev.lastTime = times.at(-1)!;
      return;
    }

    if (prev && prev.chart === chart) {
      for (const l of prev.lines) c.removePriceLine(l);
      for (const z of prev.zones) chart.removeSeries(z.series);
    }
    const zones: ZoneSeries[] = [];
    const lines: IPriceLine[] = [];
    (props.positions ?? []).forEach((p, pos) => {
      const zone = (price: number, reward: boolean) => {
        const fill = reward ? 'rgba(34,197,94,0.16)' : 'rgba(239,68,68,0.16)';
        const series = chart.addSeries(BaselineSeries, {
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          lineVisible: false,
          topLineColor: 'transparent',
          bottomLineColor: 'transparent',
          baseValue: { type: 'price', price: p.entry },
          topFillColor1: reward ? fill : 'transparent',
          topFillColor2: reward ? fill : 'transparent',
          bottomFillColor1: reward ? 'transparent' : fill,
          bottomFillColor2: reward ? 'transparent' : fill,
          // The price scale fits the candles only; a far-off stop/target would flatten them (zoom out to see it).
          autoscaleInfoProvider: () => null,
        });
        series.setData(spans[pos].map((t) => ({ time: t as Time, value: price })));
        series.setSeriesOrder(0); // behind the candles
        zones.push({ series, price, pos });
      };
      if (showPos && p.target != null) zone(p.target, true);
      if (showPos && p.stop != null) zone(p.stop, false);
      const line = (price: number, color: string, title: string, style = LineStyle.Dashed) =>
        lines.push(c.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title }));
      line(p.entry, '#8b95a5', `Entry ${p.shares}`, LineStyle.Solid);
      line(breakEven(p.entry, p.shares, fees), '#e2e8f0', 'BE', LineStyle.Dotted);
      if (showPos && p.stop != null) line(p.stop, DOWN, 'SL');
      if (showPos && p.target != null) line(p.target, UP, 'TP');
      const d = daily[pos];
      if (d) {
        line(d.stop, '#fb923c', 'D-SL', LineStyle.LargeDashed);
        line(d.target, '#2dd4bf', 'D-TP', LineStyle.LargeDashed);
      }
    });
    // First time zones appear on this chart: scroll so the whole box is in view (keeps the zoom).
    if (zones.length && !(prev && prev.chart === chart && prev.zones.length)) {
      const ts = chart.timeScale();
      const r = ts.getVisibleLogicalRange();
      const end = times.length - 1 + future.length + 2;
      if (r && r.to < end) ts.setVisibleLogicalRange({ from: r.from + (end - r.to), to: end });
    }
    overlays.current = { chart, posKey, lastTime: times.at(-1)!, zones, lines };
  }, [props.positions, props.fees, props.tf, props.atrMult, props.showPosLevels, props.showDailyLevels, dailyAtr, loadedTick]);

  // Tick the forming candle with the live price between refreshes.
  useEffect(() => {
    const b = lastBar.current;
    const p = props.livePrice;
    if (!b || !p || !candles.current) return;
    const now = Date.now();
    let current = false;
    if (props.tf === 'D') current = b.time === kstDate(now);
    else if (props.tf === 'W') current = b.time === weekStart(kstDate(now));
    else current = (b.time as number) + Number(props.tf) * 60 > chartTime(now);
    if (!current) return;
    const h = Math.max(b.h, p, props.tf === 'D' && props.quote?.high ? props.quote.high : 0);
    const l = Math.min(b.l, p, props.tf === 'D' && props.quote?.low ? props.quote.low : Infinity);
    candles.current.update({ time: b.time as Time, open: b.o, high: h, low: l, close: p });
    showLast.current();
  }, [props.livePrice, props.tf, props.quote]);

  return (
    <div className={`chart-box ${tool !== 'select' ? 'drawing' : ''}`}>
      <div ref={el} className="chart" />
      <div ref={ohlcBox} className="chart-ohlc mono" />
      <div className="draw-tools">
        {TOOL_ICONS.map((b) => (
          <button key={b.tool} className={tool === b.tool ? 'active' : ''} title={b.title} onClick={() => setTool(b.tool)}>
            {svg(b.icon)}
          </button>
        ))}
        <span className="draw-sep" />
        {DRAW_COLORS.map((c) => (
          <button
            key={c}
            className={`swatch ${color === c ? 'active' : ''}`}
            title={selectedId != null ? 'Recolour the selected drawing' : 'Colour for new drawings'}
            onClick={() => pickColor(c)}
          >
            <span style={{ background: c }} />
          </button>
        ))}
        <span className="draw-sep" />
        <button
          title="Delete the selected drawing (Delete key)"
          disabled={selectedId == null}
          onClick={() => selectedId != null && deleteDrawing(selectedId)}
        >
          {svg(<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />)}
        </button>
        <button title="Clear all drawings on this stock" disabled={!drawings.length} onClick={clearDrawings}>
          {svg(<path d="M6 6l12 12M18 6L6 18" />)}
        </button>
        <span className="draw-sep" />
        <button
          className={`log-btn ${logScale ? 'active' : ''}`}
          title={logScale ? 'Log price scale (click for normal)' : 'Normal price scale (click for log)'}
          onClick={toggleLog}
        >
          LOG
        </button>
      </div>
      {loading && <div className="chart-overlay muted">Loading…</div>}
      {error && <div className="chart-overlay down">{error}</div>}
    </div>
  );
}
