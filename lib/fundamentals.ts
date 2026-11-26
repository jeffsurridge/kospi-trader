// Fundamental Quality score: the 13-metric checklist from Fundamental-Analysis.md,
// adapted to Korean data (Naver + OpenDART). Pure functions, no I/O.
//
// Korean adaptations:
//   #2  ROE threshold 12% (Korean market average is ~8-10%)
//   #4  Naver's 부채비율 = total liabilities / equity (a bit stricter than debt / equity)
//   #6  Institutional ownership -> foreign ownership % + 20-day foreign & institutional net buying
//   #7  Short interest -> erratic-move flag (days in the last 6 months where the stock moved
//       15%+ more than its index: stock-specific pumps/dumps, not market-wide crash days)
//   #9  Beat rate -> operating profit positive in the last 5 quarters and up year-on-year
//   #10 Revisions -> our own daily snapshots of Naver's consensus EPS
//   #12 Sector vs SPY -> sector 3-month return vs the (equal-weighted) market
import type { FcfYear } from './dart';
import type { Finance } from './naver';

export type MetricGroup =
  | 'PROFITABILITY'
  | 'BALANCE SHEET'
  | 'SMART MONEY'
  | 'EARNINGS PREDICTABILITY'
  | 'SECTOR CONTEXT';

export type Metric = {
  id: number;
  group: MetricGroup;
  label: string;
  value: string;
  verdict: string;
  pass: boolean;
  na?: boolean;
  /** how far past the threshold (relative), used to pick the biggest risk when everything passes */
  headroom?: number;
};

export type FundInput = {
  annual: Finance;
  quarter: Finance;
  trend: { foreign: number; institution: number; foreignHold: number }[];
  foreignRate: number | null;
  cnsEps: number | null;
  erraticDays: number | null;
  ret63: number | null;
  fcf: FcfYear[] | null;
  buyback: { active: boolean; last: { date: string; title: string } | null } | null;
  sector: { ret63: number; members: number; marketRet63: number } | null;
  sectorName: string | null;
  revision: { now: number; past: number; pastDate: string } | null;
  trackingSince: string | null;
  dartEnabled: boolean;
};

export type FundResult = { metrics: Metric[]; score: number; tier: 1 | 2 | 3; biggestRisk: string };

export const THRESHOLDS = {
  netMargin: 10,
  roe: 12,
  revenueGrowth: 8,
  debtToEquity: 1.5,
  foreignHoldMin: 10,
  erraticMovePct: 15,
  erraticMaxDays: 2,
  revisionPct: 1,
  epsGrowth: 10,
  rsBandPct: 2,
};

const p1 = (n: number) => `${n >= 0 ? '' : '-'}${Math.abs(n).toFixed(1)}%`;
const signedPct = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;
const krwB = (n: number) => {
  const a = Math.abs(n);
  const s = a >= 1e12 ? `₩${(a / 1e12).toFixed(2)}T` : `₩${(a / 1e9).toFixed(0)}B`;
  return n < 0 ? `-${s}` : s;
};
const shares = (n: number) => {
  const a = Math.abs(n);
  const s = a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(0)}K` : `${a}`;
  return `${n >= 0 ? '+' : '-'}${s}`;
};

function actualIdx(f: Finance) {
  return f.periods.flatMap((p, i) => (p.consensus ? [] : [i]));
}
const v = (f: Finance, row: string, i: number | undefined) => (i == null ? null : f.rows[row]?.[i] ?? null);

/** Index of the same quarter one year earlier (by period key YYYYMM). */
function yearAgo(f: Finance, i: number | undefined) {
  if (i == null) return undefined;
  const k = f.periods[i].key;
  const target = `${Number(k.slice(0, 4)) - 1}${k.slice(4)}`;
  const j = f.periods.findIndex((p) => p.key === target && !p.consensus);
  return j >= 0 ? j : undefined;
}

const growth = (now: number | null, prev: number | null) =>
  now == null || prev == null || prev === 0 ? null : ((now - prev) / Math.abs(prev)) * 100;

export function evaluateFundamentals(x: FundInput): FundResult {
  const m: Metric[] = [];
  const add = (mt: Metric) => m.push(mt);
  const na = (id: number, group: MetricGroup, label: string, why: string): Metric => ({
    id, group, label, value: 'N/A', verdict: why, pass: false, na: true,
  });

  const qa = actualIdx(x.quarter);
  const aa = actualIdx(x.annual);
  const lastQ = qa.at(-1);
  const yaQ = yearAgo(x.quarter, lastQ);
  const lastA = aa.at(-1);
  const prevA = aa.at(-2);
  const qLabel = lastQ != null ? x.quarter.periods[lastQ].title.replace(/\.$/, '') : '';

  // 1. Net margin (TTM from the last 4 quarters, else latest year)
  {
    let margin: number | null = null;
    let basis = '';
    if (qa.length >= 4) {
      const last4 = qa.slice(-4);
      const ni = last4.map((i) => v(x.quarter, '당기순이익', i));
      const rev = last4.map((i) => v(x.quarter, '매출액', i));
      if (ni.every((n) => n != null) && rev.every((n) => n != null && n !== 0)) {
        const sum = (arr: (number | null)[]) => (arr as number[]).reduce((a, b) => a + b, 0);
        margin = (sum(ni) / sum(rev)) * 100;
        basis = 'TTM';
      }
    }
    if (margin == null && lastA != null) {
      margin = v(x.annual, '순이익률', lastA);
      basis = x.annual.periods[lastA].title.replace(/\.$/, '');
    }
    add(
      margin == null
        ? na(1, 'PROFITABILITY', 'Net Profit Margin', 'no revenue data (financials report differently)')
        : {
            id: 1, group: 'PROFITABILITY', label: 'Net Profit Margin', value: `${p1(margin)} (${basis})`,
            verdict: margin > THRESHOLDS.netMargin ? 'PASS' : 'FAIL', pass: margin > THRESHOLDS.netMargin,
            headroom: margin / THRESHOLDS.netMargin - 1,
          },
    );
  }

  // 2. ROE
  {
    const roe = v(x.annual, 'ROE', lastA) ?? v(x.quarter, 'ROE', lastQ);
    add(
      roe == null
        ? na(2, 'PROFITABILITY', `ROE (≥${THRESHOLDS.roe}% KR)`, 'not reported')
        : {
            id: 2, group: 'PROFITABILITY', label: `ROE (≥${THRESHOLDS.roe}% KR)`, value: p1(roe),
            verdict: roe >= THRESHOLDS.roe ? 'PASS' : 'FAIL', pass: roe >= THRESHOLDS.roe,
            headroom: roe / THRESHOLDS.roe - 1,
          },
    );
  }

  // 3. Revenue growth YoY (latest quarter vs same quarter last year, else annual)
  {
    let g = growth(v(x.quarter, '매출액', lastQ), v(x.quarter, '매출액', yaQ));
    let basis = qLabel ? `${qLabel} YoY` : '';
    if (g == null) {
      g = growth(v(x.annual, '매출액', lastA), v(x.annual, '매출액', prevA));
      basis = 'annual';
    }
    add(
      g == null
        ? na(3, 'PROFITABILITY', 'Revenue Growth (YoY)', 'not enough history')
        : {
            id: 3, group: 'PROFITABILITY', label: 'Revenue Growth (YoY)', value: `${signedPct(g)} (${basis})`,
            verdict: g > THRESHOLDS.revenueGrowth ? 'PASS' : 'FAIL', pass: g > THRESHOLDS.revenueGrowth,
            headroom: (g - THRESHOLDS.revenueGrowth) / 100,
          },
    );
  }

  // 4. Debt-to-equity (liabilities / equity)
  {
    const r = v(x.quarter, '부채비율', lastQ) ?? v(x.annual, '부채비율', lastA);
    const de = r == null ? null : r / 100;
    add(
      de == null
        ? na(4, 'BALANCE SHEET', 'Liabilities-to-Equity', 'not reported')
        : {
            id: 4, group: 'BALANCE SHEET', label: 'Liabilities-to-Equity', value: de.toFixed(2),
            verdict: de < THRESHOLDS.debtToEquity ? 'PASS' : 'FAIL', pass: de < THRESHOLDS.debtToEquity,
            headroom: 1 - de / THRESHOLDS.debtToEquity,
          },
    );
  }

  // 5. Free cash flow (OpenDART)
  {
    const f = x.fcf ?? [];
    const last = f.at(-1);
    const prev = f.at(-2);
    if (!x.dartEnabled) add(na(5, 'BALANCE SHEET', 'Free Cash Flow', 'add OpenDart_API to .env'));
    else if (!last) add(na(5, 'BALANCE SHEET', 'Free Cash Flow', 'no cash flow statement on DART'));
    else {
      const trend = prev ? (last.fcf > prev.fcf ? ', growing' : ', shrinking') : '';
      add({
        id: 5, group: 'BALANCE SHEET', label: 'Free Cash Flow', value: `${krwB(last.fcf)} (FY${last.year}${trend})`,
        verdict: last.fcf > 0 ? 'PASS' : 'FAIL', pass: last.fcf > 0,
        headroom: last.cfo ? last.fcf / Math.abs(last.cfo) : 0,
      });
    }
  }

  // 6. Smart money: foreign ownership + 20-day foreign & institutional net buying
  {
    if (!x.trend.length) add(na(6, 'SMART MONEY', 'Foreign + Institutional', 'no investor flow data'));
    else {
      const net = x.trend.reduce((s, r) => s + r.foreign + r.institution, 0);
      const hold = Number.isFinite(x.trend[0].foreignHold) ? x.trend[0].foreignHold : x.foreignRate ?? 0;
      const pass = net > 0 && hold >= THRESHOLDS.foreignHoldMin;
      add({
        id: 6, group: 'SMART MONEY', label: 'Foreign + Institutional',
        value: `foreign own ${hold.toFixed(1)}% · 20d net ${shares(net)} sh`,
        verdict: pass ? 'PASS' : net <= 0 ? 'FAIL (net selling)' : 'FAIL (low foreign ownership)', pass,
        headroom: pass ? hold / 100 : 0,
      });
    }
  }

  // 7. Erratic-move flag (replaces short interest)
  {
    const n = x.erraticDays;
    add(
      n == null
        ? na(7, 'SMART MONEY', `±${THRESHOLDS.erraticMovePct}% days (6m)`, 'not enough price history')
        : {
            id: 7, group: 'SMART MONEY', label: `±${THRESHOLDS.erraticMovePct}% days (6m)`, value: `${n} day${n === 1 ? '' : 's'}`,
            verdict: n <= THRESHOLDS.erraticMaxDays ? 'CLEAN' : 'ELEVATED — pump/dump risk',
            pass: n <= THRESHOLDS.erraticMaxDays, headroom: n === 0 ? 1 : 0.2,
          },
    );
  }

  // 8. Buybacks (OpenDART filings, last 12 months)
  {
    if (!x.dartEnabled) add(na(8, 'SMART MONEY', 'Buyback Program', 'add OpenDart_API to .env'));
    else if (!x.buyback) add(na(8, 'SMART MONEY', 'Buyback Program', 'DART lookup failed'));
    else {
      const l = x.buyback.last;
      add({
        id: 8, group: 'SMART MONEY', label: 'Buyback Program',
        value: x.buyback.active && l ? `Active (filed ${l.date.slice(0, 4)}-${l.date.slice(4, 6)}-${l.date.slice(6)})` : 'None in 12m',
        verdict: x.buyback.active ? 'Active' : 'None', pass: x.buyback.active, headroom: 0.5,
      });
    }
  }

  // 9. Earnings consistency (replaces beat rate)
  {
    const ops = qa.slice(-5).map((i) => v(x.quarter, '영업이익', i));
    const opNow = v(x.quarter, '영업이익', lastQ);
    const opYa = v(x.quarter, '영업이익', yaQ);
    if (ops.length < 5 || ops.some((o) => o == null)) add(na(9, 'EARNINGS PREDICTABILITY', 'Earnings Consistency', 'fewer than 5 quarters'));
    else {
      const positive = ops.filter((o) => o! > 0).length;
      const up = opNow != null && opYa != null && opNow >= opYa;
      const pass = positive === 5 && up;
      add({
        id: 9, group: 'EARNINGS PREDICTABILITY', label: 'Earnings Consistency',
        value: `op. profit positive ${positive}/5 qtrs, ${up ? 'up' : 'down'} YoY`,
        verdict: pass ? 'PASS' : 'FAIL', pass, headroom: 0.3,
      });
    }
  }

  // 10. Analyst revision trend (our own consensus snapshots)
  {
    if (x.cnsEps == null) add(na(10, 'EARNINGS PREDICTABILITY', 'Analyst Revision Trend', 'no analyst coverage'));
    else if (!x.revision) {
      add({
        id: 10, group: 'EARNINGS PREDICTABILITY', label: 'Analyst Revision Trend',
        value: `cons. EPS ₩${Math.round(x.cnsEps).toLocaleString('en-US')}`,
        verdict: `NEUTRAL (tracking since ${x.trackingSince ?? 'today'})`, pass: true, headroom: 0.3,
      });
    } else {
      const ch = growth(x.revision.now, x.revision.past) ?? 0;
      const dir = ch > THRESHOLDS.revisionPct ? 'UPWARD' : ch < -THRESHOLDS.revisionPct ? 'DOWNWARD ⚠️' : 'NEUTRAL';
      add({
        id: 10, group: 'EARNINGS PREDICTABILITY', label: 'Analyst Revision Trend',
        value: `cons. EPS ${signedPct(ch)} since ${x.revision.pastDate}`,
        verdict: dir, pass: ch >= -THRESHOLDS.revisionPct, headroom: ch / 10,
      });
    }
  }

  // 11. EPS growth YoY (latest quarter vs same quarter last year)
  {
    const now = v(x.quarter, 'EPS', lastQ);
    const prev = v(x.quarter, 'EPS', yaQ);
    if (now == null || prev == null) add(na(11, 'EARNINGS PREDICTABILITY', 'EPS Growth (YoY)', 'not enough history'));
    else if (prev <= 0) {
      add({
        id: 11, group: 'EARNINGS PREDICTABILITY', label: 'EPS Growth (YoY)',
        value: now > 0 ? `turned positive (${qLabel})` : `still negative (${qLabel})`,
        verdict: now > 0 ? 'PASS' : 'FAIL', pass: now > 0, headroom: 0.1,
      });
    } else {
      const g = growth(now, prev)!;
      add({
        id: 11, group: 'EARNINGS PREDICTABILITY', label: 'EPS Growth (YoY)', value: `${signedPct(g)} (${qLabel})`,
        verdict: g > THRESHOLDS.epsGrowth ? 'PASS' : 'FAIL', pass: g > THRESHOLDS.epsGrowth,
        headroom: (g - THRESHOLDS.epsGrowth) / 100,
      });
    }
  }

  // 12. Sector vs KOSPI (3 months)
  {
    const s = x.sector;
    const name = x.sectorName ?? 'sector';
    if (!s) add(na(12, 'SECTOR CONTEXT', 'Sector vs Market (3m)', 'sector not computed yet'));
    else {
      const pass = s.ret63 >= s.marketRet63;
      add({
        id: 12, group: 'SECTOR CONTEXT', label: 'Sector vs Market (3m)',
        value: `${name} ${signedPct(s.ret63 * 100)} vs mkt ${signedPct(s.marketRet63 * 100)}`,
        verdict: pass ? 'Outperforming' : 'Underperforming', pass, headroom: s.ret63 - s.marketRet63,
      });
    }
  }

  // 13. Stock vs sector peers (3 months)
  {
    const s = x.sector;
    if (!s || x.ret63 == null) add(na(13, 'SECTOR CONTEXT', 'Stock vs Sector (3m)', 'sector not computed yet'));
    else {
      const diff = (x.ret63 - s.ret63) * 100;
      const verdict = diff > THRESHOLDS.rsBandPct ? 'Leading' : diff < -THRESHOLDS.rsBandPct ? 'Lagging' : 'In-line';
      add({
        id: 13, group: 'SECTOR CONTEXT', label: 'Stock vs Sector (3m)',
        value: `${signedPct(x.ret63 * 100)} vs sector ${signedPct(s.ret63 * 100)}`,
        verdict, pass: verdict !== 'Lagging', headroom: diff / 100,
      });
    }
  }

  const score = m.filter((x) => x.pass).length;
  const tier: 1 | 2 | 3 = score >= 11 ? 1 : score >= 8 ? 2 : 3;
  return { metrics: m, score, tier, biggestRisk: pickRisk(m) };
}

// Failures that hurt a technical trend most come first.
const RISK_ORDER = [5, 4, 10, 7, 6, 12, 13, 9, 1, 2, 3, 11, 8];

function pickRisk(m: Metric[]) {
  const byId = new Map(m.map((x) => [x.id, x]));
  for (const id of RISK_ORDER) {
    const x = byId.get(id);
    if (x && !x.pass && !x.na) return `${x.label}: ${x.value} — ${x.verdict}`;
  }
  for (const id of RISK_ORDER) {
    const x = byId.get(id);
    if (x && x.na) return `${x.label}: no data (${x.verdict})`;
  }
  // everything passed: flag the metric with the least headroom
  const weakest = [...m].sort((a, b) => (a.headroom ?? 1) - (b.headroom ?? 1))[0];
  return weakest ? `Thinnest margin: ${weakest.label} ${weakest.value}` : 'None found';
}
