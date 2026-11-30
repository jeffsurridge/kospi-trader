'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Settings } from '@/lib/settings';
import type { Alert, Candidate, Quote, Tf } from '@/lib/types';
import { CAP_LABEL, capTier } from '@/lib/capTier';
import { CLOSE_MIN, OPEN_MIN, isWeekday, kstMinutes } from '@/lib/kst';
import type { Fundamentals, Position } from '@/lib/types';
import AlertFeed from './AlertFeed';
import { FundVerdict, type FundState } from './FundamentalsCard';
import CandidateTable from './CandidateTable';
import { SnipeToggle } from './Crosshair';
import { feesOf } from '@/lib/positions';
import { INDEX_CODES, isIndex } from '@/lib/queries';
import Chart from './Chart';
import SettingsModal from './SettingsModal';
import StockPanel from './StockPanel';
import { num, pct } from './format';
import { audioReady, playAlertSound, unlockAudio } from './sound';

const SOUND_PREF = 'kospi-trader:sound';
const TF_PREF = 'kospi-trader:tf';
const LEVELS_PREF = 'kospi-trader:levels';

function sessionLabel(now: Date) {
  if (!isWeekday(now)) return { text: 'Weekend', cls: 'closed' };
  const m = kstMinutes(now);
  if (m < OPEN_MIN) return { text: 'Pre-market', cls: 'pre' };
  if (m <= CLOSE_MIN) return { text: 'Market open', cls: 'open' };
  return { text: 'Closed', cls: 'closed' };
}

export default function Dashboard() {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [stats, setStats] = useState<{ scanned: number; confluence: number; as_of: string | null } | null>(null);
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [settings, setSettings] = useState<Settings | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // KOSPI / KOSDAQ index open in the chart (no stock panels, watchlist or fundamentals)
  const selIndex = isIndex(selected);
  const [tf, setTf] = useState<Tf>('10');
  const [connected, setConnected] = useState(false);
  const [soundOn, setSoundOn] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [setupsTick, setSetupsTick] = useState(0);
  // Starts null so the server render and first browser render match (no clock on the server).
  const [now, setNow] = useState<Date | null>(null);
  const soundRef = useRef(false);

  const [positions, setPositions] = useState<{ open: Position[]; closed: Position[] }>({ open: [], closed: [] });
  const loadPositions = useCallback(async () => {
    const r = await fetch('/api/positions').then((r) => r.json());
    setPositions({ open: r.open ?? [], closed: r.closed ?? [] });
  }, []);

  const loadCandidates = useCallback(async () => {
    const r = await fetch('/api/candidates').then((r) => r.json());
    setCandidates(r.candidates ?? []);
    setStats(r.stats ?? null);
  }, []);

  // initial load
  useEffect(() => {
    fetch('/api/alerts')
      .then((r) => r.json())
      .then((r) => setAlerts(r.alerts ?? []));
    fetch('/api/settings')
      .then((r) => r.json())
      .then((s: Settings) => {
        setSettings(s);
        let saved: string | null = null;
        try {
          saved = localStorage.getItem(TF_PREF);
        } catch {}
        setTf((saved ?? String(s.entryTimeframes?.[0] ?? 10)) as Tf);
      });
    loadCandidates();
    loadPositions();
  }, [loadCandidates, loadPositions]);

  // live stream
  useEffect(() => {
    const es = new EventSource('/api/stream');
    es.addEventListener('hello', () => setConnected(true));
    es.onerror = () => setConnected(false);
    es.addEventListener('alert', (e) => {
      const a = JSON.parse((e as MessageEvent).data) as Alert;
      setAlerts((prev) => (prev.some((x) => x.id === a.id) ? prev : [a, ...prev]));
      if (soundRef.current) playAlertSound(a.kind);
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
        const tier = capTier(a.market_cap, a.price);
        const tags = [tier ? CAP_LABEL[tier] : null, a.tier ? `T${a.tier}` : null].filter(Boolean).join(' ');
        const n = new Notification(`${a.kind.toUpperCase()} · ${tags ? `[${tags}] ` : ''}${a.name} (${a.code})`, {
          body: a.message,
          tag: `alert-${a.id}`,
        });
        n.onclick = () => {
          window.focus();
          setSelected(a.code);
        };
      }
    });
    es.addEventListener('quotes', (e) => {
      const rows = JSON.parse((e as MessageEvent).data) as Quote[];
      setQuotes((prev) => {
        const next = { ...prev };
        for (const r of rows) next[r.code] = r;
        return next;
      });
    });
    es.addEventListener('setups', () => {
      loadCandidates();
      setSetupsTick((t) => t + 1);
    });
    return () => es.close();
  }, [loadCandidates]);

  // clock
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  // Alerts are ON by default (unless you turned them off). Browsers still block audio until the
  // first click/keypress on the page, so we unlock on the first interaction anywhere.
  useEffect(() => {
    let pref = 'on';
    try {
      pref = localStorage.getItem(SOUND_PREF) ?? 'on';
    } catch {}
    if (pref !== 'on') return;
    soundRef.current = true;
    setSoundOn(true);
    unlockAudio(); // works straight away if the browser allows it
    const check = setTimeout(() => setAudioBlocked(!audioReady()), 500);
    const onFirst = () => {
      unlockAudio();
      setAudioBlocked(false);
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', onFirst, { once: true });
    window.addEventListener('keydown', onFirst, { once: true });
    return () => {
      clearTimeout(check);
      window.removeEventListener('pointerdown', onFirst);
      window.removeEventListener('keydown', onFirst);
    };
  }, []);

  const toggleSound = async () => {
    const next = !soundOn;
    if (next) {
      unlockAudio();
      setAudioBlocked(false);
      playAlertSound('watch');
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        await Notification.requestPermission().catch(() => {});
      }
    }
    soundRef.current = next;
    setSoundOn(next);
    try {
      localStorage.setItem(SOUND_PREF, next ? 'on' : 'off');
    } catch {}
  };

  // default selection
  useEffect(() => {
    if (selected) return;
    const first = alerts[0]?.code ?? candidates[0]?.code;
    if (first) setSelected(first);
  }, [alerts, candidates, selected]);

  // Fundamentals for the open stock (shared by the chart header and the fundamentals card)
  const [fund, setFund] = useState<Fundamentals | null>(null);
  const [fundState, setFundState] = useState<FundState>('loading');
  const fundReq = useRef(0);
  const loadFund = useCallback(async (code: string, refresh = false) => {
    const id = ++fundReq.current;
    setFundState('loading');
    try {
      const r = await fetch(`/api/fundamentals?code=${code}${refresh ? '&refresh=1' : ''}`).then((r) => r.json());
      if (id !== fundReq.current) return; // a newer stock was selected meanwhile
      if (r && !r.error) {
        setFund(r);
        setFundState('ok');
      } else setFundState('error');
    } catch {
      if (id === fundReq.current) setFundState('error');
    }
  }, []);
  useEffect(() => {
    if (!selected) return;
    setFund(null);
    if (selIndex) return;
    loadFund(selected);
  }, [selected, selIndex, loadFund]);

  // tell the worker which stock is open so it streams quotes for it
  useEffect(() => {
    if (!selected || selIndex) return;
    fetch('/api/focus', { method: 'POST', body: JSON.stringify({ code: selected }) }).catch(() => {});
  }, [selected, selIndex]);

  // Watchlist state of the open stock (for the star by the timeframe tabs)
  const [selWatch, setSelWatch] = useState(false);
  const [selSnipe, setSelSnipe] = useState(false);
  useEffect(() => {
    if (!selected || selIndex) return;
    let off = false;
    fetch(`/api/setup?code=${selected}`)
      .then((r) => r.json())
      .then((r) => {
        if (off) return;
        setSelWatch(!!r?.watch);
        setSelSnipe(!!r?.snipe);
      })
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [selected, selIndex, setupsTick]);

  // Which stop / target lines the chart shows for open positions (remembered across reloads).
  const [levels, setLevels] = useState({ pos: true, daily: true });
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(LEVELS_PREF) ?? 'null');
      if (v && typeof v === 'object') setLevels({ pos: v.pos !== false, daily: v.daily !== false });
    } catch {}
  }, []);
  const toggleLevel = (k: 'pos' | 'daily') =>
    setLevels((l) => {
      const next = { ...l, [k]: !l[k] };
      try {
        localStorage.setItem(LEVELS_PREF, JSON.stringify(next));
      } catch {}
      return next;
    });

  // The chosen timeframe sticks when you switch stocks (and across reloads).
  const chooseTf = (t: Tf) => {
    setTf(t);
    try {
      localStorage.setItem(TF_PREF, t);
    } catch {}
  };

  const openAlert = (a: Alert) => {
    setSelected(a.code);
    if (!a.read) markRead([a.id]);
  };

  const markRead = async (ids: number[] | 'all') => {
    setAlerts((prev) => prev.map((a) => (ids === 'all' || ids.includes(a.id) ? { ...a, read: true } : a)));
    await fetch('/api/alerts', {
      method: 'PATCH',
      body: JSON.stringify(ids === 'all' ? { all: true } : { ids }),
    });
  };

  const clearRead = async () => {
    setAlerts((prev) => prev.filter((a) => !a.read));
    await fetch('/api/alerts', { method: 'DELETE' });
  };

  const toggleWatch = async (code: string, on: boolean) => {
    if (code === selected) setSelWatch(on);
    if (on) await fetch('/api/watchlist', { method: 'POST', body: JSON.stringify({ code }) });
    else await fetch(`/api/watchlist?code=${code}`, { method: 'DELETE' });
    loadCandidates();
    setSetupsTick((t) => t + 1);
  };

  const toggleSnipe = async (code: string, on: boolean) => {
    if (code === selected) setSelSnipe(on);
    if (on) await fetch('/api/watchlist', { method: 'POST', body: JSON.stringify({ code, list: 'sniper' }) });
    else await fetch(`/api/watchlist?code=${code}&list=sniper`, { method: 'DELETE' });
    loadCandidates();
    setSetupsTick((t) => t + 1);
  };

  /** Quick settings change from the D+W filter bar (saved, so the worker's alerts follow it). */
  const updateSettings = async (patch: Partial<Settings>) => {
    setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
    const saved = await fetch('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }).then((r) => r.json());
    setSettings(saved);
    loadCandidates();
  };

  const unread = alerts.filter((a) => !a.read).length;
  useEffect(() => {
    document.title = unread ? `(${unread}) KOSPI Trader` : 'KOSPI Trader';
  }, [unread]);

  const session = now ? sessionLabel(now) : { text: '', cls: 'closed' };
  const primaryTf = String(settings?.entryTimeframes?.[0] ?? 10);
  const tfs: Tf[] = useMemo(() => {
    const intr = (settings?.entryTimeframes ?? [10]).map(String) as Tf[];
    return [...new Set<Tf>(['1', '5', '10', ...intr, '60', '240'])].sort((a, b) => Number(a) - Number(b)).concat(['D', 'W']);
  }, [settings]);

  const selQuote = selected ? quotes[selected] : undefined;
  const fees = useMemo(() => feesOf(settings), [settings]);
  const selPositions = useMemo(() => positions.open.filter((p) => p.code === selected), [positions.open, selected]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          KOSPI<span>Trader</span>
        </div>
        {INDEX_CODES.map((ix) => {
          const qx = quotes[ix];
          return (
            qx && (
              <button
                key={ix}
                className={`index ${selected === ix ? 'active' : ''}`}
                title={`Open the ${ix} chart`}
                onClick={() => setSelected(ix)}
              >
                <span className="muted">{ix}</span>
                <strong>{num(qx.price, 2)}</strong>
                <span className={qx.change_pct >= 0 ? 'up' : 'down'}>{pct(qx.change_pct)}</span>
              </button>
            )
          );
        })}
        {now && (
          <div className={`session ${session.cls}`}>
            <span className="dot" />
            {session.text}
            <span className="muted">{now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Seoul' })} KST</span>
          </div>
        )}
        <div className="spacer" />
        <div className={`conn ${connected ? 'ok' : 'bad'}`} title={connected ? 'Live' : 'Reconnecting…'}>
          <span className="dot" />
          {connected ? 'Live' : 'Offline'}
        </div>
        {soundOn && audioBlocked && <span className="warn small">Click anywhere to unmute alerts</span>}
        <button className={`btn ${soundOn ? 'btn-on' : 'btn-cta'}`} onClick={toggleSound}>
          {soundOn ? '🔔 Alerts on' : '🔕 Alerts muted'}
        </button>
        <button className="btn" onClick={() => setShowSettings(true)}>
          Settings
        </button>
      </header>

      <main className="grid">
        <AlertFeed
          alerts={alerts}
          selected={selected}
          onOpen={openAlert}
          onMarkAll={() => markRead('all')}
          onClearRead={clearRead}
        />

        <section className="center">
          {selected ? (
            <>
              <div className="card chart-card">
                <div className="chart-head">
                  <div className="tf-tabs">
                    {tfs.map((t) => (
                      <button key={t} className={t === tf ? 'active' : ''} onClick={() => chooseTf(t)}>
                        {t === 'D' ? 'Daily' : t === 'W' ? 'Weekly' : t === '60' ? '1h' : t === '240' ? '4h' : `${t}m`}
                      </button>
                    ))}
                  </div>
                  {selIndex ? (
                    <span className="chart-ticker">{selected} index</span>
                  ) : (
                    <>
                      <button
                        className={`chart-star ${selWatch ? 'on' : ''}`}
                        title={selWatch ? 'Remove from watchlist' : 'Add to watchlist'}
                        onClick={() => toggleWatch(selected, !selWatch)}
                      >
                        {selWatch ? '★' : '☆'}
                      </button>
                      <SnipeToggle
                        className="chart-snipe"
                        size={16}
                        on={selSnipe}
                        onToggle={(on) => toggleSnipe(selected, on)}
                      />
                      <span className="chart-ticker">{selected}</span>
                      <FundVerdict f={fund} />
                    </>
                  )}
                  <div className="spacer" />
                  {selPositions.length > 0 && (
                    <div className="level-toggles">
                      <button
                        className={levels.pos ? 'on' : ''}
                        title="The position's own stop and target (as logged)"
                        onClick={() => toggleLevel('pos')}
                      >
                        <i className="sw pos" /> SL/TP
                      </button>
                      <button
                        className={levels.daily ? 'on' : ''}
                        title={`Hybrid: stop ${settings?.atrMultDaily ?? 1}× the daily ATR below your entry, target 3R`}
                        onClick={() => toggleLevel('daily')}
                      >
                        <i className="sw daily" /> Daily SL/TP
                      </button>
                    </div>
                  )}
                  <div className="legend">
                    <span className="l9">EMA 9</span>
                    <span className="l20">EMA 20</span>
                    <span className="l50">EMA 50</span>
                    <span className="l200">SMA 200</span>
                  </div>
                </div>
                <Chart
                  code={selected}
                  tf={tf}
                  livePrice={selQuote?.price ?? null}
                  quote={selQuote}
                  positions={selPositions}
                  fees={fees}
                  atrMult={settings?.atrMultDaily}
                  atrPeriod={settings?.atrPeriod}
                  showPosLevels={levels.pos}
                  showDailyLevels={levels.daily}
                />
              </div>
              {settings && !selIndex && (
                <StockPanel
                  code={selected}
                  settings={settings}
                  quote={selQuote}
                  refreshKey={setupsTick}
                  onToggleWatch={toggleWatch}
                  fund={fund}
                  fundState={fundState}
                  onRefreshFund={() => selected && loadFund(selected, true)}
                  positions={selPositions}
                  onPositionsChange={loadPositions}
                />
              )}
            </>
          ) : (
            <div className="card empty">
              <h2>Waiting for the first scan…</h2>
              <p className="muted">
                The worker is downloading daily history for the whole market. The first run takes a few minutes;
                after that it only fetches what's new.
              </p>
            </div>
          )}
        </section>

        <CandidateTable
          settings={settings}
          onFilterChange={updateSettings}
          candidates={candidates}
          quotes={quotes}
          stats={stats}
          primaryTf={primaryTf}
          selected={selected}
          onSelect={setSelected}
          onToggleWatch={toggleWatch}
          onToggleSnipe={toggleSnipe}
          positions={positions}
        />
      </main>

      {showSettings && settings && (
        <SettingsModal
          settings={settings}
          onClose={() => setShowSettings(false)}
          onSaved={(s) => {
            setSettings(s);
            setShowSettings(false);
            loadCandidates();
          }}
        />
      )}
    </div>
  );
}
