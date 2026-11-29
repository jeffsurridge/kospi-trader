// Fetches fundamentals inputs (Naver + OpenDART), scores them and stores the result.
import { dartKey, fetchBuybacks, fetchCorpCodes, fetchFcf, fetchYtd } from './dart';
import { q } from './db';
import { evaluateFundamentals, FLOW_DAYS, SCORE_VERSION, THRESHOLDS } from './fundamentals';
import { addDays, compact, kstDate } from './kst';
import {
  fetchFinance,
  fetchIndexDaily,
  fetchIndustryGroups,
  fetchIntegration,
  fetchInvestorTrend,
} from './naver';
import { loadDaily } from './store';

const DART_TTL_DAYS = 7;

/** DART corp codes + official English names, and Naver sector names. Once a day is plenty. */
export async function syncReferenceData() {
  const corps = await fetchCorpCodes();
  if (corps.length) {
    await q(
      `update stocks s set corp_code = u.corp, name_en = u.en
       from unnest($1::text[], $2::text[], $3::text[]) as u(code, corp, en)
       where s.code = u.code`,
      [corps.map((c) => c.stockCode), corps.map((c) => c.corpCode), corps.map((c) => c.nameEn)],
    );
  }
  const groups = await fetchIndustryGroups();
  if (groups.length) {
    await q(
      `insert into industries (no, name) select * from unnest($1::int[], $2::text[])
       on conflict (no) do update set name = excluded.name`,
      [groups.map((g) => g.no), groups.map((g) => g.name)],
    );
  }
  return { corps: corps.length, sectors: groups.length };
}

// Index daily returns (KOSPI / KOSDAQ), cached for a few hours.
const indexCache = new Map<string, { at: number; ret: Map<string, number> }>();
async function indexReturns(market: 'KOSPI' | 'KOSDAQ') {
  const hit = indexCache.get(market);
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.ret;
  const rows = await fetchIndexDaily(market, addDays(kstDate(), -220));
  const ret = new Map<string, number>();
  for (let i = 1; i < rows.length; i++) {
    const t = rows[i].t;
    ret.set(`${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`, rows[i].c / rows[i - 1].c - 1);
  }
  indexCache.set(market, { at: Date.now(), ret });
  return ret;
}

/**
 * 3-month (63 trading days) return, and the number of days in the last 6 months where the stock
 * moved 15%+ MORE than its index that day (stock-specific jumps, not market-wide crash days).
 */
async function priceStats(code: string, market: string | null) {
  const bars = await loadDaily(code);
  const today = kstDate();
  const done = bars.filter((b) => b.t < today || bars.at(-1)?.t !== today);
  const ret63 = done.length > 63 ? done[done.length - 1].c / done[done.length - 64].c - 1 : null;
  const idx = await indexReturns(market === 'KOSDAQ' ? 'KOSDAQ' : 'KOSPI').catch(() => new Map<string, number>());
  const last = done.slice(-127);
  let erratic = 0;
  for (let i = 1; i < last.length; i++) {
    const r = last[i].c / last[i - 1].c - 1;
    const excess = r - (idx.get(last[i].t) ?? 0);
    if (Math.abs(excess) * 100 >= THRESHOLDS.erraticMovePct) erratic++;
  }
  return { ret63, erraticDays: last.length > 60 ? erratic : null };
}

/** Pull everything for one stock, store raw inputs, then score. */
export async function refreshFundamentals(code: string) {
  const [stock] = await q(`select market from stocks where code = $1`, [code]);
  const [annual, quarter, integ, trend, price] = await Promise.all([
    fetchFinance(code, 'annual'),
    fetchFinance(code, 'quarter'),
    fetchIntegration(code),
    fetchInvestorTrend(code, FLOW_DAYS),
    priceStats(code, stock?.market ?? null),
  ]);

  if (integ.industryCode != null) {
    await q(`update stocks set industry_code = $2 where code = $1`, [code, integ.industryCode]);
  }
  if (integ.cnsEps != null) {
    await q(
      `insert into consensus_history (code, d, eps) values ($1, $2, $3)
       on conflict (code, d) do update set eps = excluded.eps`,
      [code, kstDate(), integ.cnsEps],
    );
  }

  // OpenDART results change rarely: cache for a week.
  const [st] = await q(`select corp_code from stocks where code = $1`, [code]);
  const [prev] = await q(`select dart, dart_at from fundamentals where code = $1`, [code]);
  let dart = prev?.dart ?? null;
  const stale = !prev?.dart_at || Date.now() - new Date(prev.dart_at).getTime() > DART_TTL_DAYS * 86_400_000;
  let dartAt: Date | null = prev?.dart_at ?? null;
  if (dartKey() && st?.corp_code && (stale || !('ytd' in (prev?.dart ?? {})))) {
    const today = kstDate();
    const year = Number(today.slice(0, 4));
    const [fcf, buyback, ytd] = await Promise.all([
      fetchFcf(st.corp_code, year).catch(() => null),
      fetchBuybacks(st.corp_code, compact(addDays(today, -365)), compact(today)).catch(() => null),
      fetchYtd(st.corp_code, year).catch(() => null),
    ]);
    dart = { fcf, buyback, ytd };
    dartAt = new Date();
  }

  const raw = {
    annual: { periods: annual.periods, rows: annual.rows },
    quarter: { periods: quarter.periods, rows: quarter.rows },
    trend: trend.map((t) => ({ foreign: t.foreign, institution: t.institution, foreignHold: t.foreignHold })),
    foreignRate: integ.foreignRate,
    cnsEps: integ.cnsEps,
    per: integ.per,
    pbr: integ.pbr,
    dividendYield: integ.dividendYield,
    ret63: price.ret63,
    erraticDays: price.erraticDays,
  };

  await q(
    `insert into fundamentals (code, raw, summary, dart, dart_at, updated_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (code) do update set raw = excluded.raw, summary = excluded.summary,
       dart = excluded.dart, dart_at = excluded.dart_at, updated_at = now()`,
    [code, JSON.stringify(raw), annual.summary, dart ? JSON.stringify(dart) : null, dartAt],
  );
  return rescore(code);
}

/** Re-score from stored inputs (no network), e.g. after sector stats change. */
export async function rescore(code: string) {
  const [row] = await q(
    `select f.raw, f.dart, f.tier, f.pending_tier, to_char(f.pending_since, 'YYYY-MM-DD') as pending_since,
            f.score_version, st.industry_code, i.name as sector_name,
            ss.ret63 as s_ret, ss.members as s_members, ss.market_ret63 as m_ret
     from fundamentals f
     join stocks st on st.code = f.code
     left join industries i on i.no = st.industry_code
     left join sector_stats ss on ss.industry_code = st.industry_code
     where f.code = $1`,
    [code],
  );
  if (!row) return null;
  const raw = row.raw;

  // Consensus EPS change vs a snapshot 7-35 days ago.
  const today = kstDate();
  const [past] = await q(
    `select to_char(d, 'YYYY-MM-DD') as d, eps from consensus_history
     where code = $1 and d <= $2::date and d >= $3::date and eps is not null order by d asc limit 1`,
    [code, addDays(today, -7), addDays(today, -35)],
  );
  const [since] = await q(`select to_char(min(d), 'YYYY-MM-DD') as d from consensus_history where code = $1`, [code]);

  const result = evaluateFundamentals({
    annual: raw.annual,
    quarter: raw.quarter,
    trend: raw.trend ?? [],
    foreignRate: raw.foreignRate,
    cnsEps: raw.cnsEps,
    erraticDays: raw.erraticDays,
    ret63: raw.ret63,
    fcf: row.dart?.fcf ?? null,
    buyback: row.dart?.buyback ?? null,
    ytd: row.dart?.ytd ?? null,
    sector:
      row.s_ret != null && row.m_ret != null ? { ret63: row.s_ret, members: row.s_members, marketRet63: row.m_ret } : null,
    sectorName: row.sector_name,
    revision: past && raw.cnsEps != null ? { now: raw.cnsEps, past: past.eps, pastDate: past.d } : null,
    trackingSince: since?.d ?? null,
    dartEnabled: !!dartKey(),
  });

  const t = settleTier(row, result.tier, today);
  await q(
    `update fundamentals set score = $2, tier = $3, metrics = $4, biggest_risk = $5,
       pending_tier = $6, pending_since = $7, score_version = $8 where code = $1`,
    [code, result.score, t.tier, JSON.stringify(result.metrics), result.biggestRisk, t.pendingTier, t.pendingSince, SCORE_VERSION],
  );
  return { ...result, tier: t.tier, pendingTier: t.pendingTier };
}

/**
 * A tier only changes once the new tier has been scored on two different days, so one noisy
 * day (a flow swing, a sector wobble) can't make a setup appear and vanish. The first score,
 * and the first score after the scoring rules change (SCORE_VERSION), apply immediately.
 */
function settleTier(
  row: { tier: number | null; pending_tier: number | null; pending_since: string | null; score_version: number | null },
  raw: number,
  today: string,
): { tier: number; pendingTier: number | null; pendingSince: string | null } {
  if (row.tier == null || row.score_version !== SCORE_VERSION || raw === row.tier) {
    return { tier: raw, pendingTier: null, pendingSince: null };
  }
  if (row.pending_tier === raw && row.pending_since) {
    if (row.pending_since < today) return { tier: raw, pendingTier: null, pendingSince: null };
    return { tier: row.tier, pendingTier: raw, pendingSince: row.pending_since };
  }
  return { tier: row.tier, pendingTier: raw, pendingSince: today };
}

/**
 * Average 3-month return per Naver sector vs the market, both equal-weighted over the stocks we
 * score. (The KOSPI index is cap-weighted and dominated by Samsung/SK Hynix, which would make
 * almost every equal-weighted sector look like it's outperforming.)
 */
export async function updateSectorStats() {
  const [m] = await q(`select avg((raw->>'ret63')::float8) as r from fundamentals where raw->>'ret63' is not null`);
  const marketRet = m?.r;
  if (marketRet == null) return;
  await q(
    `insert into sector_stats (industry_code, ret63, members, market_ret63, updated_at)
     select st.industry_code, avg((f.raw->>'ret63')::float8), count(*), $1, now()
     from fundamentals f join stocks st on st.code = f.code
     where st.industry_code is not null and f.raw->>'ret63' is not null
     group by st.industry_code
     on conflict (industry_code) do update set ret63 = excluded.ret63, members = excluded.members,
       market_ret63 = excluded.market_ret63, updated_at = now()`,
    [marketRet],
  );
}
