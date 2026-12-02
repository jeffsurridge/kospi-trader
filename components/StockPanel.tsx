'use client';

import { useEffect, useMemo, useState } from 'react';
import type { Settings } from '@/lib/settings';
import { sectorLabel } from '@/lib/sectorEn';
import { sizePosition } from '@/lib/sizing';
import { feesOf } from '@/lib/positions';
import { isMarketHours, kstDate } from '@/lib/kst';
import { atr } from '@/lib/indicators';

const BASIS_PREF = 'kospi-trader:stop-basis';
import type { Fundamentals, Position, PricePoint, PriceRange, Quote, StockDetail } from '@/lib/types';
import CapBadge from './CapBadge';
import FundamentalsCard, { type FundState } from './FundamentalsCard';
import NewsCard from './NewsCard';
import PositionCard from './PositionCard';
import { STATE_LABEL, compactKrw, krw, num, pct, usd } from './format';

type Book = { asks: { price: number; qty: number }[]; bids: { price: number; qty: number }[] };

export default function StockPanel(props: {
  code: string;
  settings: Settings;
  quote?: Quote;
  refreshKey: number;
  onToggleWatch: (code: string, on: boolean) => void;
  fund: Fundamentals | null;
  fundState: FundState;
  onRefreshFund: () => void;
  positions: Position[];
  onPositionsChange: () => void;
}) {
  const { code, settings: s } = props;
  const [d, setD] = useState<StockDetail | null>(null);
  const tfs = s.entryTimeframes.map(String);
  // Stop basis: 'D' = hybrid (daily ATR stop on your 10m entry), or an entry timeframe. Remembered.
  const [atrTf, setAtrTfState] = useState<string>('D');
  useEffect(() => {
    try {
      const v = localStorage.getItem(BASIS_PREF);
      if (v && (v === 'D' || tfs.includes(v))) setAtrTfState(v);
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const setAtrTf = (v: string) => {
    setAtrTfState(v);
    try {
      localStorage.setItem(BASIS_PREF, v);
    } catch {}
  };
  const atrMult = atrTf === 'D' ? s.atrMultDaily : s.atrMult;
  const [atrVal, setAtrVal] = useState<number | null>(null);
  const [entryInput, setEntryInput] = useState('');
  const [sharesInput, setSharesInput] = useState('');
  const [book, setBook] = useState<Book | null>(null);
  const [fx, setFx] = useState<number | null>(null);
  const [opening, setOpening] = useState(false);
  const [openErr, setOpenErr] = useState<string | null>(null);

  // USD/KRW for the dollar equivalents (server caches 5 min)
  useEffect(() => {
    const load = () =>
      fetch('/api/fx')
        .then((r) => r.json())
        .then((r) => r?.rate && setFx(r.rate))
        .catch(() => {});
    load();
    const t = setInterval(load, 5 * 60_000);
    return () => clearInterval(t);
  }, []);
  const inUsd = (n: number | null | undefined) => {
    const v = usd(n, fx);
    return v ? <span className="usd">≈ {v}</span> : null;
  };

  useEffect(() => {
    let off = false;
    fetch(`/api/setup?code=${code}`)
      .then((r) => r.json())
      .then((r) => !off && setD(r));
    return () => {
      off = true;
    };
  }, [code, props.refreshKey]);

  useEffect(() => {
    setEntryInput('');
    setSharesInput('');
  }, [code]);

  // ATR of the chosen timeframe for the stop
  useEffect(() => {
    let off = false;
    const load = () =>
      fetch(`/api/bars?code=${code}&tf=${atrTf}`)
        .then((r) => r.json())
        .then((r) => {
          if (off) return;
          if (atrTf !== 'D' || !Array.isArray(r.bars)) return setAtrVal(r.atr ?? null);
          // daily: completed days only (today's candle is still forming)
          const bars = (r.bars as { time: string; h: number; l: number; c: number }[]).filter((b) => b.time < kstDate());
          setAtrVal(atr(bars, s.atrPeriod).at(-1) ?? null);
        })
        .catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    return () => {
      off = true;
      clearInterval(t);
    };
  }, [code, atrTf, s.atrPeriod]);

  // order book
  useEffect(() => {
    let off = false;
    const load = () =>
      fetch(`/api/orderbook?code=${code}`)
        .then((r) => r.json())
        .then((r) => !off && setBook(r))
        .catch(() => {});
    load();
    const t = setInterval(() => isMarketHours() && load(), 3_000);
    return () => {
      off = true;
      clearInterval(t);
    };
  }, [code]);

  const live = props.quote?.price ?? d?.price ?? d?.daily?.close ?? null;
  const entry = entryInput ? Number(entryInput.replace(/,/g, '')) : live;
  const calc = useMemo(
    () =>
      entry && atrVal
        ? sizePosition({ entry, atr: atrVal, equityKrw: s.equityKrw, riskPct: s.riskPct, atrMult })
        : null,
    [entry, atrVal, s.equityKrw, s.riskPct, atrMult],
  );
  // Your own share count overrides the 1%-risk size; risk / value / reward follow it.
  const sharesOverride = sharesInput ? Math.floor(Number(sharesInput.replace(/,/g, ''))) : null;
  const sizing = useMemo(() => {
    if (!calc || !sharesOverride || !(sharesOverride > 0)) return calc;
    const n = sharesOverride;
    return {
      ...calc,
      shares: n,
      riskKrw: n * calc.stopDist,
      positionKrw: n * calc.entry,
      rewardKrw: n * (calc.target - calc.entry),
      capped: false,
    };
  }, [calc, sharesOverride]);
  const riskPctActual = sizing && s.equityKrw ? (sizing.riskKrw / s.equityKrw) * 100 : null;

  const openPosition = async () => {
    if (!sizing) return;
    if (!confirm(`Log a position: ${num(sizing.shares)} shares at ${num(sizing.entry)}, SL ${num(sizing.stop)}, TP ${num(sizing.target)}?`)) return;
    setOpening(true);
    setOpenErr(null);
    try {
      const r = await fetch('/api/positions', {
        method: 'POST',
        body: JSON.stringify({ code, entry: sizing.entry, shares: sizing.shares, stop: sizing.stop, target: sizing.target }),
      }).then((r) => r.json());
      if (r.error) setOpenErr(r.error);
      else {
        setEntryInput('');
        setSharesInput('');
        props.onPositionsChange();
      }
    } catch {
      setOpenErr('Failed to save');
    } finally {
      setOpening(false);
    }
  };

  const daily = d?.daily;
  const chg = props.quote?.change_pct ?? d?.change_pct ?? null;
  const maxQty = Math.max(1, ...(book?.asks ?? []).map((x) => x.qty), ...(book?.bids ?? []).map((x) => x.qty));

  return (
    <div className="panel-grid">
      {props.positions.map((p) => (
        <PositionCard key={p.id} p={p} live={live} fees={feesOf(s)} onChange={props.onPositionsChange} />
      ))}

      <div className="card">
        <div className="stock-head">
          <div>
            <h2>
              {d?.name ?? code} <span className="muted code">{code}</span>
            </h2>
            {d?.name_en && <div className="name-en">{d.name_en}</div>}
            <div className="muted small">
              <CapBadge cap={d?.market_cap} price={live} /> {d?.market}
              {d?.market_cap ? ` · cap ${compactKrw(d.market_cap)}` : ''}
              {props.fund?.sector ? ` · ${sectorLabel(props.fund.sector)}` : ''}
            </div>
          </div>
          <div className="r">
            <div className="price mono">{num(live)}</div>
            <div className={`mono ${chg != null && chg >= 0 ? 'up' : 'down'}`}>{pct(chg)}</div>
          </div>
        </div>
        <div className="row-actions">
          <button className={`btn small ${d?.watch ? 'btn-on' : ''}`} onClick={() => d && props.onToggleWatch(code, !d.watch)}>
            {d?.watch ? '★ Watching' : '☆ Watchlist'}
          </button>
          <a className="btn small" href={`https://m.stock.naver.com/domestic/stock/${code}/total`} target="_blank" rel="noreferrer">
            Naver ↗
          </a>
        </div>

        <RangeStats range={d?.range} live={live} />

        <h4>Checklist</h4>
        <ul className="checks">
          <Check ok={!!daily?.weeklyOk} label="Weekly close above 9 EMA" detail={daily ? `${num(daily.wClose)} vs ${num(daily.wEma9)}` : '—'} />
          <Check ok={!!daily?.dailyOk} label="Daily close above 9 EMA" detail={daily ? `${num(daily.close)} vs ${num(daily.dEma9)}` : '—'} />
          <Check ok={!!daily?.dStack} soft label="Daily 9 › 20 › 50 stacked" detail={daily ? `${num(daily.dEma9)} / ${num(daily.dEma20)} / ${num(daily.dEma50)}` : '—'} />
          {tfs.map((tf) => {
            const i = d?.intraday?.[tf];
            return (
              <li key={tf} className="check">
                <span className={`state ${i?.state ?? 'none'}`}>{i ? STATE_LABEL[i.state] : 'Not scanned'}</span>
                <span>{tf}m entry</span>
                <span className="muted small mono">{i?.ema9 ? `EMA9 ${num(i.ema9)}` : ''}</span>
              </li>
            );
          })}
        </ul>
        {daily && <div className="muted small">Daily as of {daily.asOf} · 20d avg traded {krw(daily.avgValue)}</div>}
      </div>

      <div className="card">
        <h4>Position size · {s.riskPct}% risk</h4>
        <div className="form-row">
          <label>Entry</label>
          <input
            className="mono"
            placeholder={num(live)}
            value={entryInput}
            onChange={(e) => setEntryInput(e.target.value)}
          />
          {entryInput && (
            <button className="link" onClick={() => setEntryInput('')}>
              use live
            </button>
          )}
        </div>
        <div className="form-row">
          <label>Shares</label>
          <input
            className="mono"
            inputMode="numeric"
            placeholder={calc ? `${num(calc.shares)} (${s.riskPct}%)` : ''}
            value={sharesInput}
            onChange={(e) => setSharesInput(e.target.value)}
          />
          {sharesInput && (
            <button className="link nowrap-btn" onClick={() => setSharesInput('')}>
              use {s.riskPct}%
            </button>
          )}
        </div>
        <div className="form-row">
          <label>Stop basis</label>
          <div className="seg">
            {[...tfs, 'D'].map((t) => (
              <button
                key={t}
                className={t === atrTf ? 'active' : ''}
                title={t === 'D' ? `Hybrid: enter on the ${tfs[0] ?? 10}m, stop ${s.atrMultDaily}× the daily ATR below entry` : undefined}
                onClick={() => setAtrTf(t)}
              >
                {t === 'D' ? 'Daily (hybrid)' : `${t}m`}
              </button>
            ))}
          </div>
        </div>
        <dl className="sizing">
          <dt>{atrTf === 'D' ? 'Daily' : `${atrTf}m`} ATR({s.atrPeriod})</dt>
          <dd className="mono">{num(atrVal, 1)}</dd>
          <dt>Stop ({atrMult}× ATR)</dt>
          <dd className="mono down">{num(sizing?.stop)}</dd>
          <dt>Take profit ({sizing?.rr ?? 3}R)</dt>
          <dd className="mono up">{num(sizing?.target)}</dd>
          <dt>Risk / share</dt>
          <dd className="mono">{num(sizing?.stopDist)}</dd>
          <dt className="big">Shares</dt>
          <dd className="mono big">
            {sharesOverride ? <span className="muted small manual-tag">manual</span> : null}
            {num(sizing?.shares)}
          </dd>
          <dt>Position value</dt>
          <dd className="mono">
            {krw(sizing?.positionKrw)} {inUsd(sizing?.positionKrw)}
          </dd>
          <dt>Risk</dt>
          <dd className="mono">
            {krw(sizing?.riskKrw)} {inUsd(sizing?.riskKrw)}{' '}
            <span className={sharesOverride && sizing && sizing.riskKrw > sizing.targetRiskKrw ? 'down' : 'muted'}>
              {sharesOverride && riskPctActual != null ? `${riskPctActual.toFixed(2)}% of account` : `/ ${krw(sizing?.targetRiskKrw)}`}
            </span>
          </dd>
          <dt>Reward at target</dt>
          <dd className="mono up">
            {krw(sizing?.rewardKrw)} {inUsd(sizing?.rewardKrw)}
          </dd>
        </dl>
        <div className="row-actions">
          <button className="btn small btn-cta nowrap-btn" disabled={!sizing?.shares || opening} onClick={openPosition}>
            {props.positions.length ? '+ Add another position' : 'Open position'}
          </button>
          <span className="muted small">Logs these numbers; edit them after if your fill differs.</span>
        </div>
        {openErr && <p className="warn small">{openErr}</p>}
        {sharesOverride && sizing && sizing.positionKrw > s.equityKrw && (
          <p className="warn small">Position value is more than your whole account ({krw(s.equityKrw)}).</p>
        )}
        {sizing?.capped && <p className="warn small">Capped by account size: the stop is tight enough that {s.riskPct}% risk would need more than your whole account.</p>}
        <p className="muted small">
          Account {krw(s.equityKrw)}
          {fx ? ` ≈ ${usd(s.equityKrw, fx)} · USD/KRW ${num(fx, 2)}` : ''} (change in Settings)
        </p>
      </div>

      <div className="card">
        <h4>Order book</h4>
        {book && (book.asks.length || book.bids.length) ? (
          <div className="book">
            {book.asks.map((a, i) => (
              <div key={`a${i}`} className="book-row ask">
                <span className="bar" style={{ width: `${(a.qty / maxQty) * 100}%` }} />
                <span className="mono">{num(a.price)}</span>
                <span className="mono">{num(a.qty)}</span>
              </div>
            ))}
            <div className="book-mid mono">{num(live)}</div>
            {book.bids.map((b, i) => (
              <div key={`b${i}`} className="book-row bid">
                <span className="bar" style={{ width: `${(b.qty / maxQty) * 100}%` }} />
                <span className="mono">{num(b.price)}</span>
                <span className="mono">{num(b.qty)}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted small">No order book right now.</p>
        )}
      </div>

      <FundamentalsCard f={props.fund} state={props.fundState} onRefresh={props.onRefreshFund} />
      <NewsCard code={code} />
    </div>
  );
}

/** 52-week high / low and all-time high, each with how far the live price is from it. */
function RangeStats({ range, live }: { range?: PriceRange; live: number | null }) {
  if (!range) return null;
  // the live price can set a new high or low before the stored bars catch up
  const top = (p: PricePoint | null) => (p && live != null && live > p.price ? { price: live, date: 'today' } : p);
  const bottom = (p: PricePoint | null) => (p && live != null && live < p.price ? { price: live, date: 'today' } : p);
  const items: [string, PricePoint | null][] = [
    ['52W high', top(range.high52)],
    ['52W low', bottom(range.low52)],
    ['All-time high', top(range.ath)],
  ];
  return (
    <div className="range-stats">
      {items.map(([label, p]) => {
        const off = p && live ? ((live - p.price) / p.price) * 100 : null;
        const at = off != null && Math.abs(off) < 0.005;
        const isLow = label === '52W low';
        return (
          <div key={label} className="range-stat" title={p ? `Set ${p.date}` : undefined}>
            <span className="muted small">{label}</span>
            <span className="mono">{num(p?.price)}</span>
            <span className={`mono small ${at ? (isLow ? 'down' : 'up') : 'muted'}`}>
              {off == null ? '—' : at ? (isLow ? 'at low' : 'at high') : `${off > 0 ? '+' : ''}${off.toFixed(1)}%`}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Check(p: { ok: boolean; label: string; detail: string; soft?: boolean }) {
  return (
    <li className="check">
      <span className={`tick ${p.ok ? 'ok' : p.soft ? 'soft' : 'no'}`}>{p.ok ? '✓' : '✕'}</span>
      <span>{p.label}</span>
      <span className="muted small mono">{p.detail}</span>
    </li>
  );
}
