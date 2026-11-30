'use client';

import { useEffect, useState } from 'react';
import type { Settings } from '@/lib/settings';
import { krw, num } from './format';

export default function SettingsModal(props: {
  settings: Settings;
  onClose: () => void;
  onSaved: (s: Settings) => void;
}) {
  const [s, setS] = useState<Settings>(props.settings);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((p) => ({ ...p, [k]: v }));
  // Raw text per field so partial decimals like "0." or "1.0" can be typed.
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [fx, setFx] = useState<number | null>(null);
  useEffect(() => {
    fetch('/api/fx')
      .then((r) => r.json())
      .then((r) => r?.rate && setFx(r.rate))
      .catch(() => {});
  }, []);
  const parse = (t: string) => Number(t.replace(/,/g, '').trim());
  const numIn = (k: keyof Settings, clears: string[] = []) => ({
    value: draft[k] ?? String(s[k] as number),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      const t = e.target.value;
      setDraft((d) => {
        const n = { ...d, [k]: t };
        for (const c of clears) delete n[c];
        return n;
      });
      const v = parse(t);
      if (t.trim() !== '' && Number.isFinite(v)) set(k, v as never);
    },
    className: 'mono',
    inputMode: 'decimal' as const,
  });
  const usdValue = draft.equityUsd ?? (fx ? String(Math.round((s.equityKrw / fx) * 100) / 100) : '');
  const onUsd = (e: React.ChangeEvent<HTMLInputElement>) => {
    const t = e.target.value;
    setDraft((d) => {
      const n: Record<string, string> = { ...d, equityUsd: t };
      delete n.equityKrw;
      return n;
    });
    const v = parse(t);
    if (fx && t.trim() !== '' && Number.isFinite(v)) set('equityKrw', Math.round(v * fx));
  };
  const toggleIn = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

  const save = async () => {
    setSaving(true);
    const r = await fetch('/api/settings', { method: 'PUT', body: JSON.stringify(s) }).then((r) => r.json());
    setSaving(false);
    props.onSaved(r);
  };

  return (
    <div className="modal-bg" onClick={props.onClose}>
      <div className="modal card" onClick={(e) => e.stopPropagation()}>
        <h3>Settings</h3>

        <fieldset>
          <legend>Risk</legend>
          <label>
            Account size (KRW)
            <input {...numIn('equityKrw', ['equityUsd'])} />
            <span className="hint">{krw(s.equityKrw)}</span>
          </label>
          <label>
            Account size (USD)
            <input className="mono" inputMode="decimal" value={usdValue} onChange={onUsd} disabled={!fx} />
            <span className="hint">{fx ? `USD/KRW ${num(fx, 2)} · either field updates the other` : 'Loading rate…'}</span>
          </label>
          <label>
            Risk per trade (%)
            <input {...numIn('riskPct')} />
          </label>
          <label>
            Stop = {s.entryTimeframes[0] ?? 10}m ATR ×
            <input {...numIn('atrMult')} />
          </label>
          <label>
            Stop = daily ATR ×
            <input {...numIn('atrMultDaily')} />
            <span className="hint">Hybrid: enter on the {s.entryTimeframes[0] ?? 10}m pullback, stop this many daily ATRs below entry, target 3R</span>
          </label>
          <label>
            ATR period
            <input {...numIn('atrPeriod')} />
          </label>
        </fieldset>

        <fieldset>
          <legend>Entry rules</legend>
          <label>
            Entry timeframes
            <div className="seg">
              {[5, 10].map((tf) => (
                <button
                  key={tf}
                  className={s.entryTimeframes.includes(tf) ? 'active' : ''}
                  onClick={() => {
                    const next = toggleIn(s.entryTimeframes, tf).sort((a, b) => b - a);
                    if (next.length) set('entryTimeframes', next);
                  }}
                >
                  {tf}m
                </button>
              ))}
            </div>
          </label>
          <label>
            Closes above 9 EMA before &quot;watch&quot;
            <input {...numIn('aboveBars')} />
          </label>
          <label>
            Pullback touch tolerance (%)
            <input {...numIn('pullbackTolPct')} />
            <span className="hint">Low within this % of the 9 EMA counts as a pullback</span>
          </label>
        </fieldset>

        <fieldset>
          <legend>Fees</legend>
          <label>
            Commission per side (%)
            <input {...numIn('commissionPct')} />
            <span className="hint">Charged on the buy and on the sell (IBKR Korea, tiered: 0.06% up to ₩2.25B a month)</span>
          </label>
          <label>
            Minimum commission per order (KRW)
            <input {...numIn('minCommissionKrw')} />
            <span className="hint">IBKR Korea tier I: ₩4,000. Applies below about {krw(s.commissionPct > 0 ? s.minCommissionKrw / (s.commissionPct / 100) : 0)} per order</span>
          </label>
          <label>
            Sell tax (%)
            <input {...numIn('sellTaxPct')} />
            <span className="hint">Securities transaction tax on sells (2026: 0.20% on KOSPI and KOSDAQ)</span>
          </label>
        </fieldset>

        <fieldset>
          <legend>Sniper setups</legend>
          <label>
            Max weeks above weekly 9 EMA
            <input {...numIn('sniperMaxWeeks')} />
            <span className="hint">Weekly close above the 9 EMA for only this many weeks (a fresh turn)</span>
          </label>
          <label>
            Max distance from weekly 9 EMA (ATR)
            <input {...numIn('sniperWeeklyAtr')} />
          </label>
          <label>
            Max distance from daily 9 EMA (ATR)
            <input {...numIn('sniperDailyAtr')} />
            <span className="hint">Not fanned out: close above the 9 EMA by at most this many ATRs</span>
          </label>
        </fieldset>

        <fieldset>
          <legend>Scanner</legend>
          <label>
            Markets
            <div className="seg">
              {(['KOSPI', 'KOSDAQ'] as const).map((m) => (
                <button
                  key={m}
                  className={s.markets.includes(m) ? 'active' : ''}
                  onClick={() => {
                    const next = toggleIn(s.markets, m);
                    if (next.length) set('markets', next);
                  }}
                >
                  {m}
                </button>
              ))}
            </div>
          </label>
          <label>
            Min 20-day avg traded value (KRW)
            <input {...numIn('minAvgValueKrw')} />
            <span className="hint">{krw(s.minAvgValueKrw)} per day</span>
          </label>
          <label>
            Min price (KRW)
            <input {...numIn('minPrice')} />
          </label>
          <label className="inline">
            <input
              type="checkbox"
              checked={s.requireEmaStack}
              onChange={(e) => set('requireEmaStack', e.target.checked)}
            />
            Also require daily 9 › 20 › 50 EMA stack
          </label>
        </fieldset>

        <div className="modal-actions">
          <button className="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn btn-cta" onClick={save} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
