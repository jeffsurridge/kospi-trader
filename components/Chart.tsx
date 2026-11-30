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
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type Time,
} from 'lightweight-charts';
import { weekStart } from '@/lib/indicators';
import { breakEven, feesOf, type Fees } from '@/lib/positions';
import { chartTime, kstDate } from '@/lib/kst';
import type { Position, Quote, Tf } from '@/lib/types';

type ApiBar = { time: string | number; o: number; h: number; l: number; c: number; v: number };

type ZoneSeries = { series: ISeriesApi<'Baseline'>; price: number; pos: number };

/** How many bars past the last candle the position zones reach. */
const ZONE_EXTEND: Record<string, number> = { '5': 24, '10': 15, D: 10, W: 6 };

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
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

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
      rightPriceScale: { borderVisible: false },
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
    const s200 = chart.addSeries(LineSeries, { ...lineOpts, color: '#e5e7eb', lineWidth: 2, lineStyle: LineStyle.Dotted });
    candles.current = c;
    chartRef.current = chart;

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
        s200.setData(r.sma200 ?? []);
        lastBar.current = bars.at(-1) ?? null;
        barTimes.current = bars.map((b) => b.time);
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
      chart.remove();
    };
  }, [props.code, props.tf]);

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
    const posKey = JSON.stringify([
      fees,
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
        });
        series.setData(spans[pos].map((t) => ({ time: t as Time, value: price })));
        series.setSeriesOrder(0); // behind the candles
        zones.push({ series, price, pos });
      };
      if (p.target != null) zone(p.target, true);
      if (p.stop != null) zone(p.stop, false);
      const line = (price: number, color: string, title: string, style = LineStyle.Dashed) =>
        lines.push(c.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title }));
      line(p.entry, '#8b95a5', `Entry ${p.shares}`, LineStyle.Solid);
      line(breakEven(p.entry, fees), '#e2e8f0', 'BE', LineStyle.Dotted);
      if (p.stop != null) line(p.stop, DOWN, 'SL');
      if (p.target != null) line(p.target, UP, 'TP');
    });

    // First time zones appear on this chart: scroll so the whole box is in view (keeps the zoom).
    if (zones.length && !(prev && prev.chart === chart && prev.zones.length)) {
      const ts = chart.timeScale();
      const r = ts.getVisibleLogicalRange();
      const end = times.length - 1 + future.length + 2;
      if (r && r.to < end) ts.setVisibleLogicalRange({ from: r.from + (end - r.to), to: end });
    }
    overlays.current = { chart, posKey, lastTime: times.at(-1)!, zones, lines };
  }, [props.positions, props.fees, props.tf, loadedTick]);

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
    <div className="chart-box">
      <div ref={el} className="chart" />
      <div ref={ohlcBox} className="chart-ohlc mono" />
      {loading && <div className="chart-overlay muted">Loading…</div>}
      {error && <div className="chart-overlay down">{error}</div>}
    </div>
  );
}
