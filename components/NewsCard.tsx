'use client';

import { useEffect, useRef, useState } from 'react';
import type { NewsScan, Sentiment } from '@/lib/news';

const DOT: Record<Sentiment, string> = { positive: '🟢', negative: '🔴', neutral: '⚪' };
const LABEL: Record<Sentiment, string> = { positive: 'Positive', negative: 'Negative', neutral: 'Neutral' };

function ago(iso: string) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

const kstTime = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' });

/** On-demand news catalyst scan (Naver headlines rated by Gemini). Sits below the fundamentals card. */
export default function NewsCard({ code }: { code: string }) {
  const [scan, setScan] = useState<NewsScan | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const current = useRef(code);

  // Show the last scan for this stock, if there is one (doesn't call Gemini).
  useEffect(() => {
    current.current = code;
    setScan(null);
    setErr(null);
    setShowAll(false);
    fetch(`/api/news?code=${code}`)
      .then((r) => r.json())
      .then((r) => current.current === code && setScan(r && !r.error ? r : null))
      .catch(() => {});
  }, [code]);

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch(`/api/news?code=${code}`, { method: 'POST' }).then((r) => r.json());
      if (current.current !== code) return;
      if (r?.error) setErr(r.error);
      else setScan(r);
    } catch {
      if (current.current === code) setErr('Scan failed');
    } finally {
      if (current.current === code) setBusy(false);
    }
  };

  const relevant = scan?.items.filter((i) => i.relevant) ?? [];
  const other = scan?.items.filter((i) => !i.relevant) ?? [];
  const shown = showAll ? [...relevant, ...other] : relevant;

  return (
    <div className="card news">
      <div className="fund-head">
        <h4>News catalyst</h4>
        {scan && (
          <span className={`news-verdict ${scan.sentiment}`}>
            {DOT[scan.sentiment]} {LABEL[scan.sentiment]} · {scan.confidence}
          </span>
        )}
        <div className="spacer" />
        {scan && (
          <span className="muted small">
            Scanned {kstTime(scan.scanned_at)} KST{scan.model ? ` · ${scan.model.replace(/^gemini-/, 'Gemini ')}` : ''}
          </span>
        )}
        <button className={scan ? 'link' : 'btn small btn-cta'} onClick={run} disabled={busy}>
          {busy ? 'Scanning…' : scan ? 'Rescan' : '📰 Scan news'}
        </button>
      </div>

      {busy && !scan && <p className="muted small">Reading recent Naver headlines and asking Gemini…</p>}
      {err && <p className="warn small">{err}</p>}
      {!scan && !busy && !err && (
        <p className="muted small">Checks the latest Naver headlines for positive or negative catalysts. Runs only when you click.</p>
      )}

      {scan && (
        <>
          <div className="news-summary">
            {scan.catalyst && scan.catalyst !== 'None' && <b>{scan.catalyst}: </b>}
            {scan.summary}
          </div>
          {shown.length > 0 && (
            <ul className="news-list">
              {shown.map((it) => (
                <li key={it.url} className={it.relevant ? '' : 'faded'}>
                  <span className="news-dot">{DOT[it.sentiment]}</span>
                  <a href={it.url} target="_blank" rel="noreferrer" title={it.title}>
                    {it.title_en || it.title}
                  </a>
                  <span className="muted small nowrap">
                    {ago(it.at)} · {it.office}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {other.length > 0 && (
            <button className="link small" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Hide' : 'Show'} {other.length} general sector/market headline{other.length > 1 ? 's' : ''}
            </button>
          )}
        </>
      )}
    </div>
  );
}
