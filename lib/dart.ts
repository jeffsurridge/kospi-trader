// OpenDART (Korea's official disclosure system). Free key in .env as OpenDart_API.
import AdmZip from 'adm-zip';

const BASE = 'https://opendart.fss.or.kr/api';

export const dartKey = () => (process.env.OpenDart_API ?? process.env.OPENDART_API ?? '').trim() || null;

async function getJson(url: string, retries = 2): Promise<any> {
  let last: unknown;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000), cache: 'no-store' });
      if (!res.ok) throw new Error(`DART HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 700 * (i + 1)));
    }
  }
  throw last;
}

export type CorpInfo = { corpCode: string; stockCode: string; nameEn: string | null };

/** stock code -> DART corp code + official English name. */
export async function fetchCorpCodes(): Promise<CorpInfo[]> {
  const key = dartKey();
  if (!key) return [];
  const res = await fetch(`${BASE}/corpCode.xml?crtfc_key=${key}`, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`DART corpCode HTTP ${res.status}`);
  const zip = new AdmZip(Buffer.from(await res.arrayBuffer()));
  const xml = zip.getEntries()[0].getData().toString('utf8');
  const out: CorpInfo[] = [];
  const re = /<list>([\s\S]*?)<\/list>/g;
  const tag = (block: string, t: string) => block.match(new RegExp(`<${t}>([^<]*)</${t}>`))?.[1]?.trim() ?? '';
  const unescape = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'").replace(/&quot;/g, '"');
  for (let m; (m = re.exec(xml)); ) {
    const stock = tag(m[1], 'stock_code');
    if (!stock) continue;
    out.push({ corpCode: tag(m[1], 'corp_code'), stockCode: stock, nameEn: unescape(tag(m[1], 'corp_eng_name')) || null });
  }
  return out;
}

export type FcfYear = { year: number; cfo: number; capex: number; fcf: number };

const amt = (v: unknown) => {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

/**
 * Free cash flow for the last 3 fiscal years from the latest annual report
 * (one call: the report includes the two prior years). Consolidated, falling back to separate.
 */
export async function fetchFcf(corpCode: string, nowYear: number): Promise<FcfYear[] | null> {
  const key = dartKey();
  if (!key) return null;
  for (const year of [nowYear - 1, nowYear - 2]) {
    for (const fs of ['CFS', 'OFS']) {
      const d = await getJson(
        `${BASE}/fnlttSinglAcntAll.json?crtfc_key=${key}&corp_code=${corpCode}&bsns_year=${year}&reprt_code=11011&fs_div=${fs}`,
      );
      if (d.status !== '000' || !d.list?.length) continue;
      const cf = d.list.filter((r: any) => r.sj_div === 'CF');
      const find = (ids: string[], names: RegExp) =>
        cf.find((r: any) => ids.includes(r.account_id)) ?? cf.find((r: any) => names.test(String(r.account_nm).replace(/\s/g, '')));
      const cfo = find(['ifrs-full_CashFlowsFromUsedInOperatingActivities'], /^영업활동(으로인한|으로부터의)?현금흐름$/);
      const capex = find(['ifrs-full_PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities'], /^유형자산의취득$/);
      if (!cfo) continue;
      const cols = ['thstrm_amount', 'frmtrm_amount', 'bfefrmtrm_amount'] as const;
      const out: FcfYear[] = [];
      cols.forEach((c, i) => {
        const o = amt(cfo[c]);
        if (o == null) return;
        const k = Math.abs(amt(capex?.[c]) ?? 0);
        out.push({ year: year - i, cfo: o, capex: k, fcf: o - k });
      });
      if (out.length) return out.sort((a, b) => a.year - b.year);
    }
  }
  return [];
}

export type YtdPair = { now: number; prev: number };
/** Year-to-date figures from the latest periodic report vs the same months a year earlier. */
export type Ytd = {
  /** e.g. "2026 9M" or "FY2025" */
  label: string;
  /** period end as YYYYMM (assumes a December year-end) */
  end: string;
  months: 3 | 6 | 9 | 12;
  revenue: YtdPair | null;
  eps: YtdPair | null;
  netIncome: YtdPair | null;
};

// Newest first: Q3, half-year, Q1 of this year, then last year's annual report and Q3.
const REPORTS = [
  { off: 0, code: '11014', months: 9 },
  { off: 0, code: '11012', months: 6 },
  { off: 0, code: '11013', months: 3 },
  { off: 1, code: '11011', months: 12 },
  { off: 1, code: '11014', months: 9 },
] as const;

/**
 * Revenue / EPS / net income for the latest report's year-to-date vs the same period last year.
 * Smoother than a single quarter: one-off items in one quarter get averaged with the others.
 */
export async function fetchYtd(corpCode: string, nowYear: number): Promise<Ytd | null> {
  const key = dartKey();
  if (!key) return null;
  for (const r of REPORTS) {
    const year = nowYear - r.off;
    for (const fs of ['CFS', 'OFS']) {
      const d = await getJson(
        `${BASE}/fnlttSinglAcntAll.json?crtfc_key=${key}&corp_code=${corpCode}&bsns_year=${year}&reprt_code=${r.code}&fs_div=${fs}`,
      );
      if (d.status !== '000' || !d.list?.length) continue;
      // Some companies put the whole income statement in the comprehensive income statement.
      const is = d.list.filter((x: any) => x.sj_div === 'IS');
      const rows = is.length ? is : d.list.filter((x: any) => x.sj_div === 'CIS');
      const find = (ids: string[], names: RegExp) =>
        rows.find((x: any) => ids.includes(x.account_id)) ??
        rows.find((x: any) => names.test(String(x.account_nm).replace(/\s/g, '')));
      const annual = r.months === 12;
      const pair = (row: any): YtdPair | null => {
        if (!row) return null;
        const now = amt(annual ? row.thstrm_amount : row.thstrm_add_amount || row.thstrm_amount);
        const prev = amt(annual ? row.frmtrm_amount : row.frmtrm_add_amount || row.frmtrm_q_amount);
        return now == null || prev == null ? null : { now, prev };
      };
      const out: Ytd = {
        label: annual ? `FY${year}` : `${year} ${r.months}M`,
        end: `${year}${String(r.months).padStart(2, '0')}`,
        months: r.months,
        revenue: pair(find(['ifrs-full_Revenue'], /^(매출액|수익\(매출액\)|영업수익|매출)$/)),
        eps: pair(find(['ifrs-full_BasicEarningsLossPerShare'], /^기본주당(순)?(이익|손익)/)),
        netIncome: pair(
          find(['ifrs-full_ProfitLossAttributableToOwnersOfParent'], /^지배기업(의)?소유주(지분|에게귀속되는)/) ??
            find(['ifrs-full_ProfitLoss'], /^(당기|반기|분기)순이익/),
        ),
      };
      if (out.revenue || out.eps || out.netIncome) return out;
    }
  }
  return null;
}

/** Buyback (자기주식 취득) decisions filed in the last 12 months. */
export async function fetchBuybacks(corpCode: string, fromYmd: string, toYmd: string) {
  const key = dartKey();
  if (!key) return null;
  const d = await getJson(
    `${BASE}/list.json?crtfc_key=${key}&corp_code=${corpCode}&bgn_de=${fromYmd}&end_de=${toYmd}&pblntf_ty=B&page_count=100`,
  );
  if (d.status !== '000' && d.status !== '013') throw new Error(`DART list: ${d.message}`);
  const hits = (d.list ?? []).filter(
    (r: any) => /자기주식/.test(r.report_nm) && /취득/.test(r.report_nm) && !/처분/.test(r.report_nm),
  );
  return {
    active: hits.length > 0,
    last: hits[0] ? { date: String(hits[0].rcept_dt), title: String(hits[0].report_nm).trim() } : null,
    count: hits.length,
  };
}
