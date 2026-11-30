'use client';

import { useState } from 'react';
import type { Alert, AlertKind } from '@/lib/types';
import CapBadge from './CapBadge';
import TierBadge from './TierBadge';
import { Crosshair } from './Crosshair';
import { takeProfit } from '@/lib/sizing';
import { KIND_LABEL, kstDay, kstTime, krw, num } from './format';

type Filter = 'all' | AlertKind;

/** A KST wall-clock time shown in the viewer's own time zone. */
const localTime = (h: number, m: number) =>
  new Date(Date.UTC(2024, 0, 3, h - 9, m)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function AlertFeed(props: {
  alerts: Alert[];
  selected: string | null;
  onOpen: (a: Alert) => void;
  onMarkAll: () => void;
  onClearRead: () => void;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [tierFilter, setTierFilter] = useState<0 | 1 | 2 | 3>(0);
  const list = props.alerts.filter(
    (a) => (filter === 'all' || a.kind === filter) && (tierFilter === 0 || a.tier === tierFilter),
  );
  const tierCount = (t: number) => props.alerts.filter((a) => a.tier === t && !a.read).length;
  const unread = props.alerts.filter((a) => !a.read).length;
  const count = (k: AlertKind) => props.alerts.filter((a) => a.kind === k && !a.read).length;

  return (
    <aside className="card feed">
      <div className="panel-head">
        <h3>
          Alerts {unread > 0 && <span className="pill">{unread}</span>}
        </h3>
        <div className="actions">
          <button className="link" onClick={props.onMarkAll} disabled={!unread}>
            Mark all read
          </button>
          <button className="link" onClick={props.onClearRead}>
            Clear read
          </button>
        </div>
      </div>
      <div className="chips">
        {(['all', 'sniper', 'entry', 'watch', 'swing'] as Filter[]).map((f) => (
          <button key={f} className={`chip ${filter === f ? 'active' : ''}`} onClick={() => setFilter(f)}>
            {f === 'all' ? 'All' : KIND_LABEL[f]}
            {f !== 'all' && count(f) > 0 && <span className="chip-count">{count(f)}</span>}
          </button>
        ))}
      </div>

      <div className="chips tier-chips">
        {([0, 1, 2, 3] as const).map((t) => (
          <button
            key={t}
            className={`chip ${tierFilter === t ? 'active' : ''} ${t ? `tc${t}` : ''}`}
            onClick={() => setTierFilter(t)}
          >
            {t === 0 ? 'All tiers' : `T${t}`}
            {t !== 0 && tierCount(t) > 0 && <span className="chip-count">{tierCount(t)}</span>}
          </button>
        ))}
      </div>

      <div className="feed-list">
        {list.length === 0 && (
          <p className="muted empty-note" suppressHydrationWarning>
            No alerts yet. During market hours ({localTime(9, 0)}–{localTime(15, 30)} your time) you&apos;ll get a
            ping when a stock with daily + weekly confluence starts closing above its 9 EMA, and again when it pulls
            back to it.
          </p>
        )}
        {list.map((a) => (
          <button
            key={a.id}
            className={`alert ${a.kind} ${a.read ? 'read' : 'unread'} ${props.selected === a.code ? 'sel' : ''}`}
            onClick={() => props.onOpen(a)}
          >
            <div className="alert-top">
              <span className={`badge ${a.kind}`}>{KIND_LABEL[a.kind]}</span>
              <CapBadge cap={a.market_cap} price={a.price} />
              <TierBadge tier={a.tier} score={a.score} />
              {a.source === 'watch' && (
                <span className="wl" title="From your watchlist (not a D+W setup)">
                  WL
                </span>
              )}
              {a.source === 'snipe' && (
                <span className="wl sn" title="From your sniper watchlist (not a sniper setup)">
                  <Crosshair size={10} /> WL
                </span>
              )}
              <span className="alert-name">{a.name}</span>
              <span className="muted code">{a.code}</span>
              <span className="alert-time muted">
                {a.tf === 'D' ? `Daily · ${kstDay(a.bar_time)}` : `${a.tf}m · ${kstTime(a.created_at)}`}
              </span>
            </div>
            <div className="alert-msg">{a.message}</div>
            {(a.kind === 'entry' || a.kind === 'sniper') && a.shares != null && (
              <div className="alert-size">
                <span>
                  Entry <b>{num(a.price)}</b>
                </span>
                <span>
                  Stop <b>{num(a.stop)}</b>
                </span>
                {a.price != null && a.stop != null && (
                  <span>
                    TP <b className="up">{num(takeProfit(a.price, a.stop))}</b>
                  </span>
                )}
                <span>
                  Qty <b>{num(a.shares)}</b>
                </span>
                <span>
                  Risk <b>{krw(a.risk_krw)}</b>
                </span>
              </div>
            )}
          </button>
        ))}
      </div>
    </aside>
  );
}
