'use client';

import { useEffect, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Time,
} from 'lightweight-charts';
import { weekStart } from '@/lib/indicators';
import { chartTime, kstDate } from '@/lib/kst';
import type { Quote, Tf } from '@/lib/types';

type ApiBar = { time: string | number; o: number; h: number; l: number; c: number; v: number };

const UP = '#22c55e';
const DOWN = '#ef4444';

export default function Chart(props: { code: string; tf: Tf; livePrice: number | null; quote?: Quote }) {
  const el = useRef<HTMLDivElement>(null);
  const candles = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const lastBar = useRef<ApiBar | null>(null);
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
    candles.current = c;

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
      chart.remove();
    };
  }, [props.code, props.tf]);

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
  }, [props.livePrice, props.tf, props.quote]);

  return (
    <div className="chart-box">
      <div ref={el} className="chart" />
      {loading && <div className="chart-overlay muted">Loading…</div>}
      {error && <div className="chart-overlay down">{error}</div>}
    </div>
  );
}
