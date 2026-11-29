'use client';

import { MAX_SCORE } from '@/lib/fundamentals';
import type { Fundamentals } from '@/lib/types';
import { sectorLabel } from '@/lib/sectorEn';
import { num } from './format';

export const TIER_VERDICT: Record<number, string> = {
  1: 'TIER 1 — HIGHLY PREDICTABLE',
  2: 'TIER 2 — CONDITIONALLY PREDICTABLE',
  3: 'TIER 3 — ERRATIC / AVOID',
};
const GROUPS = ['PROFITABILITY', 'BALANCE SHEET', 'SMART MONEY', 'EARNINGS PREDICTABILITY', 'SECTOR CONTEXT'];

export type FundState = 'loading' | 'ok' | 'error';

/** "8/11 · TIER 2 — CONDITIONALLY PREDICTABLE" pill (card header and chart header). */
export function FundVerdict({ f }: { f: Fundamentals | null }) {
  if (!f?.tier) return null;
  return (
    <>
      <span className={`fund-verdict t${f.tier}`} title={f.biggest_risk ? `Biggest risk: ${f.biggest_risk}` : undefined}>
        {f.score}/{MAX_SCORE} · {TIER_VERDICT[f.tier]}
      </span>
      {f.pending_tier != null && f.pending_tier !== f.tier && (
        <span className="muted small" title="Tier changes apply once the new tier is scored again on a later day">
          → Tier {f.pending_tier} if it holds tomorrow
        </span>
      )}
    </>
  );
}

export default function FundamentalsCard(props: { f: Fundamentals | null; state: FundState; onRefresh: () => void }) {
  const { f, state } = props;
  return (
    <div className="card fund">
      <div className="fund-head">
        <h4>Fundamentals</h4>
        <FundVerdict f={f} />
        <div className="spacer" />
        {f && (
          <span className="muted small">
            {f.sector ? `${sectorLabel(f.sector)} · ` : ''}P/E {num(f.per, 1)} · P/B {num(f.pbr, 2)} · Div {num(f.dividend_yield, 2)}%
          </span>
        )}
        <button className="link" onClick={props.onRefresh} disabled={state === 'loading'}>
          {state === 'loading' ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      {state === 'error' && !f && <p className="muted small">Couldn&apos;t load fundamentals for this stock.</p>}
      {state === 'loading' && !f && <p className="muted small">Pulling financials from Naver and OpenDART…</p>}

      {f && (
        <>
          {f.biggest_risk && (
            <div className="fund-risk">
              <b>Biggest risk:</b> {f.biggest_risk}
            </div>
          )}
          <div className="fund-grid">
            {GROUPS.map((g) => {
              const rows = f.metrics.filter((m) => m.group === g);
              if (!rows.length) return null;
              return (
                <div key={g} className="fund-group">
                  <div className="fund-group-title">
                    {g}
                    {rows.every((m) => m.context) && ' · not scored'}
                  </div>
                  {rows.map((m) => (
                    <div key={m.id} className="fund-row">
                      <span className={`tick ${m.context ? 'soft' : m.pass ? 'ok' : m.na ? 'soft' : 'no'}`}>
                        {m.pass ? '✓' : m.na ? '–' : '✕'}
                      </span>
                      <span className="fund-label">{m.label}</span>
                      <span className="fund-value mono">{m.value}</span>
                      <span className={`fund-v ${m.pass ? 'up' : m.na ? 'muted' : 'down'}`}>{m.verdict}</span>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
          {f.summary && <p className="fund-summary muted small">{f.summary}</p>}
        </>
      )}
    </div>
  );
}
