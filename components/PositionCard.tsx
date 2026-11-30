'use client';

import { useEffect, useState } from 'react';
import { positionStats, type Fees } from '@/lib/positions';
import type { Position } from '@/lib/types';
import { krw, num, pct, signedKrw } from './format';

type Field = 'entry' | 'shares' | 'stop' | 'target';
const FIELDS: { key: Field; label: string }[] = [
  { key: 'entry', label: 'Entry' },
  { key: 'shares', label: 'Shares' },
  { key: 'stop', label: 'Stop' },
  { key: 'target', label: 'Target' },
];

const toNum = (v: string) => {
  const n = Number(v.replace(/,/g, ''));
  return v.trim() && Number.isFinite(n) && n > 0 ? n : null;
};

/** One open position: live P&L, editable entry / shares / stop / target, close or delete. */
export default function PositionCard(props: { p: Position; live: number | null; fees: Fees; onChange: () => void }) {
  const { p } = props;
  const s = positionStats(p, props.live, props.fees);
  const initial = () => Object.fromEntries(FIELDS.map((f) => [f.key, p[f.key] == null ? '' : String(p[f.key])])) as Record<Field, string>;
  const [form, setForm] = useState(initial);
  const [exit, setExit] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setForm(initial()), [p.id, p.entry, p.shares, p.stop, p.target]);

  const dirty = FIELDS.some((f) => form[f.key] !== (p[f.key] == null ? '' : String(p[f.key])));

  const send = async (method: 'PATCH' | 'DELETE', body?: object) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch(method === 'DELETE' ? `/api/positions?id=${p.id}` : '/api/positions', {
        method,
        body: body ? JSON.stringify({ id: p.id, ...body }) : undefined,
      }).then((r) => r.json());
      if (r.error) setErr(r.error);
      else props.onChange();
    } catch {
      setErr('Failed to save');
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    send('PATCH', {
      entry: toNum(form.entry) ?? undefined,
      shares: toNum(form.shares) ?? undefined,
      stop: toNum(form.stop),
      target: toNum(form.target),
    });

  const close = () => {
    const price = toNum(exit) ?? props.live;
    if (!price) return setErr('Enter an exit price');
    if (confirm(`Close ${num(p.shares)} shares at ${num(price)}?`)) send('PATCH', { close: true, exit_price: price });
  };

  const opened = new Date(p.opened_at).toLocaleString('en-GB', {
    timeZone: 'Asia/Seoul',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <div className="card pos-card">
      <div className="pos-head">
        <h4>Open position</h4>
        <span className="muted small">opened {opened} KST</span>
        <div className="spacer" />
        {s.hit && <span className={`state hit-${s.hit}`}>{s.hit === 'stop' ? 'Stop hit' : 'Target hit'}</span>}
      </div>

      <div className="pos-body">
        <div className="pos-pnl">
          <div className={`mono big ${(s.pnlKrw ?? 0) >= 0 ? 'up' : 'down'}`}>{signedKrw(s.pnlKrw)}</div>
          <div className={`mono ${(s.pnlPct ?? 0) >= 0 ? 'up' : 'down'}`}>
            {pct(s.pnlPct)} · {s.r == null ? '—' : `${s.r >= 0 ? '+' : ''}${s.r.toFixed(2)}R`}
          </div>
          <div className="muted small">
            {s.riskKrw != null && (s.riskKrw > 0 ? `${krw(s.riskKrw)} at risk to the stop` : `${krw(-s.riskKrw)} locked in at the stop`)}
          </div>
          <div
            className="small"
            title={`Sell at or above this price to be flat after the buy and sell commission (${(props.fees.commission * 100).toFixed(3)}% each, min ₩${props.fees.minCommission.toLocaleString()} per order) and the ${(props.fees.sellTax * 100).toFixed(2)}% sell tax`}
          >
            <span className="muted">Break-even </span>
            <b className="mono">{num(s.breakEven)}</b>
            {s.mark != null && (
              <span className={`mono ${s.mark >= s.breakEven ? 'up' : 'down'}`}>
                {' '}
                ({pct(((s.mark - s.breakEven) / s.breakEven) * 100, 2)})
              </span>
            )}
          </div>
          <div className="muted small">Fees {krw(s.feesKrw)} · P&amp;L is after fees</div>
        </div>

        <div className="pos-fields">
          {FIELDS.map((f) => (
            <label key={f.key}>
              <span className={f.key === 'stop' ? 'down' : f.key === 'target' ? 'up' : 'muted'}>{f.label}</span>
              <input className="mono" value={form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
            </label>
          ))}
        </div>

        <div className="pos-actions">
          {dirty ? (
            <>
              <button className="btn small btn-on" disabled={busy} onClick={save}>
                Save changes
              </button>
              <button className="link" onClick={() => setForm(initial())}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <label>
                <span className="muted">Exit price</span>
                <input className="mono" placeholder={num(props.live)} value={exit} onChange={(e) => setExit(e.target.value)} />
              </label>
              <button className="btn small" disabled={busy} onClick={close}>
                Close {exit ? 'at price' : 'at live'}
              </button>
              <button
                className="link"
                disabled={busy}
                onClick={() => confirm('Delete this position? (No history is kept.)') && send('DELETE')}
              >
                Delete
              </button>
            </>
          )}
        </div>
      </div>
      {err && <p className="warn small">{err}</p>}
    </div>
  );
}
