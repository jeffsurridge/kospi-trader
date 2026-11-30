'use client';

import { useEffect, useMemo, useState } from 'react';
import type { Candidate, Position, Quote } from '@/lib/types';
import { feesOf, positionStats } from '@/lib/positions';
import type { CapTier } from '@/lib/capTier';
import type { Settings } from '@/lib/settings';
import CapBadge from './CapBadge';
import TierBadge from './TierBadge';
import { Crosshair, SnipeToggle } from './Crosshair';
import { compactKrw, krw, num, pct, signedKrw } from './format';

type Tab = 'setups' | 'sniper' | 'snipewl' | 'watch' | 'pos' | 'all';
type Market = 'ALL' | 'KOSPI' | 'KOSDAQ';
type Sort = 'value' | 'gain' | 'loss' | 'cap' | 'fund' | 'name';

type UniverseRow = {
  code: string;
  name: string;
  market: string;
  market_cap: number | null;
  tier: number | null;
  score: number | null;
  watch: boolean;
  daily_ok: boolean | null;
  weekly_ok: boolean | null;
  d_stack: boolean | null;
  confluence: boolean | null;
  price: number | null;
  change_pct: number | null;
  value: number | null;
};

const STATE_RANK: Record<string, number> = { triggered: 0, armed: 1, idle: 2 };
const STATE_SHORT: Record<string, string> = { triggered: 'Pullback', armed: 'Above', idle: 'Waiting' };
const PAGE = 200;

const CAP_OPTS: { key: CapTier; label: string }[] = [
  { key: 'large', label: 'Large' },
  { key: 'mid', label: 'Mid' },
  { key: 'small', label: 'Small' },
  { key: 'dog', label: '💩' },
];
const ALL_CAPS: CapTier[] = ['large', 'mid', 'small', 'dog'];

export default function CandidateTable(props: {
  settings: Settings | null;
  onFilterChange: (patch: Partial<Settings>) => void;
  candidates: Candidate[];
  quotes: Record<string, Quote>;
  stats: { scanned: number; confluence: number; as_of: string | null } | null;
  primaryTf: string;
  selected: string | null;
  onSelect: (code: string) => void;
  onToggleWatch: (code: string, on: boolean) => void;
  onToggleSnipe: (code: string, on: boolean) => void;
  positions: { open: Position[]; closed: Position[] };
}) {
  const [tab, setTab] = useState<Tab>('setups');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{ code: string; name: string; market: string }[]>([]);
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [results]);
  const pick = (code: string) => {
    props.onSelect(code);
    setQuery('');
  };

  // "All stocks" tab
  const [market, setMarket] = useState<Market>('ALL');
  const [sort, setSort] = useState<Sort>('value');
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [universe, setUniverse] = useState<{ rows: UniverseRow[]; total: number }>({ rows: [], total: 0 });

  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }
    const t = setTimeout(async () => {
      const r = await fetch(`/api/search?q=${encodeURIComponent(query.trim())}`).then((r) => r.json());
      setResults(r.results ?? []);
    }, 200);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => setLimit(PAGE), [market, sort, filter]);

  useEffect(() => {
    if (tab !== 'all') return;
    let off = false;
    const load = async () => {
      const qs = new URLSearchParams({ market, sort, q: filter.trim(), limit: String(limit) });
      const r = await fetch(`/api/universe?${qs}`).then((r) => r.json());
      if (!off) setUniverse({ rows: r.rows ?? [], total: r.total ?? 0 });
    };
    const t0 = setTimeout(load, filter ? 200 : 0);
    const t = setInterval(load, 30_000); // re-sort as prices move
    return () => {
      off = true;
      clearTimeout(t0);
      clearInterval(t);
    };
  }, [tab, market, sort, filter, limit]);

  const rows = useMemo(() => {
    const list = props.candidates.filter((c) =>
      tab === 'watch' ? c.watch : tab === 'sniper' ? c.sniper : tab === 'snipewl' ? c.snipe : c.eligible,
    );
    return list
      .map((c) => {
        const q = props.quotes[c.code];
        const price = q?.price ?? c.price ?? c.close;
        const intr = c.intraday?.[props.primaryTf];
        const dist = intr?.ema9 && price ? ((price - intr.ema9) / intr.ema9) * 100 : null;
        return { c, price, chg: q?.change_pct ?? c.change_pct, state: intr?.state ?? null, dist };
      })
      .sort(
        (a, b) =>
          (STATE_RANK[a.state ?? ''] ?? 3) - (STATE_RANK[b.state ?? ''] ?? 3) ||
          // sniper: tightest to the daily 9 EMA first
          (tab === 'sniper' || tab === 'snipewl' ? Math.abs(a.c.d_ext ?? 99) - Math.abs(b.c.d_ext ?? 99) : 0) ||
          Math.abs(a.dist ?? 99) - Math.abs(b.dist ?? 99),
      );
  }, [props.candidates, props.quotes, props.primaryTf, tab]);

  const nSetups = props.candidates.filter((c) => c.eligible).length;
  const nSniper = props.candidates.filter((c) => c.sniper).length;
  const nSnipe = props.candidates.filter((c) => c.snipe).length;
  const sniped = (code: string) => props.candidates.some((c) => c.code === code && c.snipe);
  const sniperTab = tab === 'sniper' || tab === 'snipewl';
  const nBase = props.candidates.filter((c) => c.base).length;
  const maxTier = props.settings?.setupMaxTier ?? 3;
  const caps = props.settings?.setupCaps?.length ? props.settings.setupCaps : ALL_CAPS;
  const filtered = maxTier < 3 || caps.length < ALL_CAPS.length;
  const toggleCap = (k: CapTier) => {
    const next = caps.includes(k) ? caps.filter((x) => x !== k) : [...caps, k];
    if (next.length) props.onFilterChange({ setupCaps: next });
  };
  const posRows = useMemo(() => {
    const live = (p: Position) => props.quotes[p.code]?.price ?? p.price;
    const fees = feesOf(props.settings);
    return {
      open: props.positions.open.map((p) => ({ p, s: positionStats(p, live(p), fees) })),
      closed: props.positions.closed.map((p) => ({ p, s: positionStats(p, null, fees) })),
    };
  }, [props.positions, props.quotes, props.settings]);
  const openPnl = posRows.open.reduce((a, r) => a + (r.s.pnlKrw ?? 0), 0);
  const openRisk = posRows.open.reduce((a, r) => a + Math.max(0, r.s.riskKrw ?? 0), 0);

  const nWatch = props.candidates.filter((c) => c.watch).length;
  const watched = (code: string) => props.candidates.some((c) => c.code === code && c.watch);

  const star = (code: string, on: boolean) => (
    <button
      className={`star ${on ? 'on' : ''}`}
      title={on ? 'Remove from watchlist' : 'Add to watchlist'}
      onClick={(e) => {
        e.stopPropagation();
        props.onToggleWatch(code, !on);
      }}
    >
      {on ? '★' : '☆'}
    </button>
  );

  const hfBadges = (r: { weekly_ok: boolean | null; daily_ok: boolean | null; d_stack: boolean | null }) => (
    <>
      {r.weekly_ok != null && <span className={`hf ${r.weekly_ok ? 'ok' : 'no'}`}>W</span>}
      {r.daily_ok != null && <span className={`hf ${r.daily_ok ? 'ok' : 'no'}`}>D</span>}
      {r.d_stack && <span className="hf stack">9›20›50</span>}
    </>
  );

  /** Sniper row detail: weeks above the weekly 9 EMA, distance from the 9 EMAs in ATRs, weekly 50 overhead. */
  // Hand-picked stocks may sit outside the sniper limits: those values are greyed out.
  const maxWeeks = props.settings?.sniperMaxWeeks ?? 2;
  const wLim = props.settings?.sniperWeeklyAtr ?? 1;
  const dLim = props.settings?.sniperDailyAtr ?? 1;
  const sniperBadges = (c: Candidate, price: number | null) => {
    const w50Over = c.w_ema50 != null && price != null && c.w_ema50 > price ? ((c.w_ema50 - price) / price) * 100 : null;
    const wOk = c.w_above != null && c.w_above >= 1 && c.w_above <= maxWeeks;
    return (
      <>
        {c.w_above != null && (
          <span className={`hf ${wOk ? 'ok' : 'no'}`} title="Completed weekly closes in a row above the weekly 9 EMA">
            W{c.w_above}
          </span>
        )}
        {c.w_ext != null && (
          <span className={`hf ${c.w_ext > 0 && c.w_ext <= wLim ? 'sn' : 'no'}`} title="Price above the weekly 9 EMA, in weekly ATRs">
            W {c.w_ext.toFixed(1)}A
          </span>
        )}
        {c.d_ext != null && (
          <span className={`hf ${c.d_ext > 0 && c.d_ext <= dLim ? 'sn' : 'no'}`} title="Daily close above the daily 9 EMA, in daily ATRs">
            D {c.d_ext.toFixed(1)}A
          </span>
        )}
        {w50Over != null && (
          <span className="hf no" title="Weekly 50 EMA is above the price: possible resistance">
            W50 +{w50Over.toFixed(0)}%
          </span>
        )}
      </>
    );
  };

  return (
    <aside className="card list">
      <div className="search">
        <input
          placeholder="Search name or code (e.g. 005930)"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuery('');
            if (!results.length) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              pick(results[Math.min(active, results.length - 1)].code);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((i) => (i + 1) % results.length);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((i) => (i - 1 + results.length) % results.length);
            }
          }}
        />
        {results.length > 0 && (
          <div className="search-results">
            {results.map((r, i) => (
              <div key={r.code} className={`search-row ${i === active ? 'active' : ''}`} onMouseEnter={() => setActive(i)}>
                <button className="search-pick" onClick={() => pick(r.code)}>
                  <span>{r.name}</span>
                  <span className="muted">
                    {r.code} · {r.market}
                  </span>
                </button>
                {star(r.code, watched(r.code))}
                <SnipeToggle on={sniped(r.code)} onToggle={(on) => props.onToggleSnipe(r.code, on)} />
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="tabs">
        <button className={tab === 'setups' ? 'active' : ''} onClick={() => setTab('setups')}>
          D+W setups <span className="muted">{filtered ? `${nSetups}/${nBase}` : nSetups}</span>
        </button>
        <button
          className={tab === 'sniper' ? 'active' : ''}
          onClick={() => setTab('sniper')}
          title="Fresh weekly turn (1-2 weeks above the weekly 9 EMA), price within 1 ATR of the weekly and daily 9 EMAs"
        >
          Sniper <span className="muted">{nSniper}</span>
        </button>
        <button
          className={tab === 'snipewl' ? 'active' : ''}
          onClick={() => setTab('snipewl')}
          title="Your sniper watchlist: scanned on 10m for sniper entries even without the D+W rules"
        >
          <Crosshair size={12} /> Sniper WL <span className="muted">{nSnipe}</span>
        </button>
        <button className={tab === 'watch' ? 'active' : ''} onClick={() => setTab('watch')}>
          Watchlist <span className="muted">{nWatch}</span>
        </button>
        <button className={tab === 'pos' ? 'active' : ''} onClick={() => setTab('pos')}>
          Positions <span className="muted">{props.positions.open.length}</span>
        </button>
        <button className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>
          All stocks
        </button>
      </div>

      {(tab === 'setups' || tab === 'sniper') && (
        <div className="setup-filter">
          <div className="seg">
            {([
              [3, 'All tiers'],
              [2, 'T1–2'],
              [1, 'T1'],
            ] as const).map(([t, label]) => (
              <button key={t} className={maxTier === t ? 'active' : ''} onClick={() => props.onFilterChange({ setupMaxTier: t })}>
                {label}
              </button>
            ))}
          </div>
          <div className="cap-toggles">
            {CAP_OPTS.map((o) => (
              <button
                key={o.key}
                className={`cap-toggle ${caps.includes(o.key) ? `on ${o.key}` : ''}`}
                onClick={() => toggleCap(o.key)}
                title={caps.includes(o.key) ? `Hide ${o.label}` : `Show ${o.label}`}
              >
                {o.label}
              </button>
            ))}
          </div>
          <div className="filter-note muted">🔔 Alerts follow this filter · watchlist always alerts</div>
        </div>
      )}

      {tab === 'all' && (
        <div className="all-controls">
          <div className="seg">
            {(['ALL', 'KOSPI', 'KOSDAQ'] as Market[]).map((m) => (
              <button key={m} className={market === m ? 'active' : ''} onClick={() => setMarket(m)}>
                {m === 'ALL' ? 'All' : m}
              </button>
            ))}
          </div>
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="value">Most traded</option>
            <option value="gain">Top gainers</option>
            <option value="loss">Top losers</option>
            <option value="cap">Market cap</option>
            <option value="fund">Fundamentals score</option>
            <option value="name">Name</option>
          </select>
          <input
            className="all-filter"
            placeholder="Filter…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
      )}

      <div className="table-wrap">
        <table className="table">
          <colgroup>
            <col style={{ width: 30 }} />
            <col />
            <col style={{ width: 84 }} />
            <col style={{ width: 58 }} />
            <col style={{ width: 76 }} />
          </colgroup>
          <thead>
            <tr>
              <th />
              <th>Stock</th>
              <th className="r">Price</th>
              <th className="r">{tab === 'pos' ? 'P&L' : 'Chg'}</th>
              {tab === 'pos' ? (
                <th className="r" title="Profit / loss in multiples of the initial risk (entry to the stop you opened with)">
                  R
                </th>
              ) : tab === 'all' ? (
                <th className="r" title="Traded value today">
                  Value
                </th>
              ) : (
                <th className="r" title={`Live price vs ${props.primaryTf}m 9 EMA, and the ${props.primaryTf}m entry state`}>
                  {props.primaryTf}m EMA9
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {tab === 'pos' &&
              posRows.open.map(({ p, s }) => (
                <tr key={p.id} className={props.selected === p.code ? 'sel' : ''} onClick={() => props.onSelect(p.code)}>
                  <td>{star(p.code, watched(p.code))}</td>
                  <td>
                    <div className="name">
                      <CapBadge cap={p.market_cap} price={s.mark} />
                      <TierBadge tier={p.tier} score={p.score} />
                      {p.name}
                    </div>
                    <div className="muted small nowrap" title={`SL ${num(p.stop)} · TP ${num(p.target)} · break-even ${num(s.breakEven)} after fees`}>
                      {num(p.shares)} @ {num(p.entry)}
                    </div>
                  </td>
                  <td className="r mono">{num(s.mark)}</td>
                  <td className={`r mono ${(s.pnlPct ?? 0) >= 0 ? 'up' : 'down'}`}>{pct(s.pnlPct, 1)}</td>
                  <td className="r">
                    <div className={`mono ${(s.r ?? 0) >= 0 ? 'up' : 'down'}`}>{s.r == null ? '—' : `${s.r >= 0 ? '+' : ''}${s.r.toFixed(2)}R`}</div>
                    {s.hit && <span className={`state mini hit-${s.hit}`}>{s.hit === 'stop' ? 'Stop hit' : 'Target hit'}</span>}
                  </td>
                </tr>
              ))}

            {tab === 'pos' && posRows.closed.length > 0 && (
              <tr className="group-row">
                <td colSpan={5}>Closed</td>
              </tr>
            )}
            {tab === 'pos' &&
              posRows.closed.map(({ p, s }) => (
                <tr key={p.id} className={`closed ${props.selected === p.code ? 'sel' : ''}`} onClick={() => props.onSelect(p.code)}>
                  <td />
                  <td>
                    <div className="name">{p.name}</div>
                    <div className="muted small nowrap">
                      {num(p.shares)} @ {num(p.entry)} → {num(p.exit_price)}
                    </div>
                  </td>
                  <td className={`r mono ${(s.pnlKrw ?? 0) >= 0 ? 'up' : 'down'}`}>{signedKrw(s.pnlKrw)}</td>
                  <td className={`r mono ${(s.pnlPct ?? 0) >= 0 ? 'up' : 'down'}`}>{pct(s.pnlPct, 1)}</td>
                  <td className={`r mono ${(s.r ?? 0) >= 0 ? 'up' : 'down'}`}>{s.r == null ? '—' : `${s.r >= 0 ? '+' : ''}${s.r.toFixed(2)}R`}</td>
                </tr>
              ))}

            {(tab === 'setups' || sniperTab || tab === 'watch') &&
              rows.map(({ c, price, chg, state, dist }) => (
                <tr key={c.code} className={props.selected === c.code ? 'sel' : ''} onClick={() => props.onSelect(c.code)}>
                  <td>
                    {sniperTab ? (
                      <SnipeToggle on={c.snipe} onToggle={(on) => props.onToggleSnipe(c.code, on)} />
                    ) : (
                      star(c.code, c.watch)
                    )}
                  </td>
                  <td>
                    <div className="name">
                      <CapBadge cap={c.market_cap} price={price} />
                      <TierBadge tier={c.tier} score={c.score} />
                      {c.name}
                    </div>
                    <div className="muted small nowrap">
                      {c.code}
                      {sniperTab ? sniperBadges(c, price) : hfBadges(c)}
                    </div>
                  </td>
                  <td className="r mono">{num(price)}</td>
                  <td className={`r mono ${chg != null && chg >= 0 ? 'up' : 'down'}`}>{pct(chg, 1)}</td>
                  <td className="r">
                    <div className="mono">{pct(dist, 1)}</div>
                    {state && <span className={`state mini ${state}`}>{STATE_SHORT[state]}</span>}
                  </td>
                </tr>
              ))}

            {tab === 'all' &&
              universe.rows.map((r) => {
                const q = props.quotes[r.code];
                const price = q?.price ?? r.price;
                const chg = q?.change_pct ?? r.change_pct;
                return (
                  <tr key={r.code} className={props.selected === r.code ? 'sel' : ''} onClick={() => props.onSelect(r.code)}>
                    <td>{star(r.code, r.watch)}</td>
                    <td>
                      <div className="name">
                        <CapBadge cap={r.market_cap} price={price} />
                        <TierBadge tier={r.tier} score={r.score} />
                        {r.name}
                      </div>
                      <div className="muted small nowrap">
                        {r.code}
                        <span className={`mk ${r.market === 'KOSDAQ' ? 'kq' : 'ks'}`}>{r.market === 'KOSDAQ' ? 'KQ' : 'KS'}</span>
                        {r.confluence && hfBadges(r)}
                      </div>
                    </td>
                    <td className="r mono">{num(price)}</td>
                    <td className={`r mono ${chg != null && chg >= 0 ? 'up' : 'down'}`}>{pct(chg, 1)}</td>
                    <td className="r mono muted">{compactKrw(q?.value ?? r.value)}</td>
                  </tr>
                );
              })}
          </tbody>
        </table>

        {tab === 'all' && universe.rows.length < universe.total && (
          <button className="btn small more" onClick={() => setLimit((l) => l + PAGE)}>
            Show more ({num(universe.total - universe.rows.length)} left)
          </button>
        )}
        {tab === 'pos' && posRows.open.length === 0 && (
          <p className="muted empty-note">
            No open positions. Open a stock and press “Open position” in the Position size card to log one; its entry,
            stop and target are then drawn on the chart.
          </p>
        )}
        {(tab === 'setups' || sniperTab || tab === 'watch') && rows.length === 0 && (
          <p className="muted empty-note">
            {tab === 'watch'
              ? 'Star a stock (search above, or from All stocks) to always scan it, even without daily/weekly confluence.'
              : tab === 'snipewl'
                ? 'Click the crosshair on a stock (in search, the Sniper tab, or next to the star above the chart) to add it. It gets SNIPER pings when a 10m bar dips to the 9 EMA and closes above it, even if it isn’t a D+W setup.'
                : tab === 'sniper'
                ? `No sniper setups right now: none of the ${nSetups} filtered D+W setups turned up on the weekly in the last ${props.settings?.sniperMaxWeeks ?? 2} weeks while staying within ${props.settings?.sniperDailyAtr ?? 1} ATR of the daily 9 EMA.`
                : filtered && nBase > 0
                ? `No setups match the filter (${nBase} D+W setups in total).`
                : 'No setups yet. The first scan of the market takes a few minutes.'}
          </p>
        )}
      </div>

      <div className="foot muted small">
        {tab === 'pos'
          ? `${posRows.open.length} open · P&L ${signedKrw(openPnl)} · at risk ${krw(openRisk)}`
          : tab === 'all'
          ? `${num(universe.total)} listed stocks${market === 'ALL' ? '' : ` on ${market}`}`
          : props.stats &&
            `${num(props.stats.scanned)} scanned · ${num(props.stats.confluence)} with D+W confluence${
              props.stats.as_of ? ` · daily as of ${props.stats.as_of}` : ''
            }`}
      </div>
    </aside>
  );
}
