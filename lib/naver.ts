// Unofficial Naver Finance endpoints (the same JSON the Naver website loads).
// No key needed. Keep request rates gentle.
import { compact, kstDate, naverStamp, parseNaverDateTime } from './kst';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

export type Bar = { t: string; o: number; h: number; l: number; c: number; v: number }; // daily, t = YYYY-MM-DD
export type MBar = { ts: number; o: number; h: number; l: number; c: number; v: number }; // minute, ts = epoch ms

const num = (v: unknown): number => {
  if (typeof v === 'number') return v;
  if (v == null) return NaN;
  return Number(String(v).replace(/,/g, ''));
};

async function getJson<T = any>(url: string, retries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Referer: 'https://m.stock.naver.com/' },
        signal: AbortSignal.timeout(10_000),
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return (await res.json()) as T;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

export type ListedStock = { code: string; name: string; market: string; endType: string; marketCap: number };

export async function fetchMarketList(market: 'KOSPI' | 'KOSDAQ'): Promise<ListedStock[]> {
  const out: ListedStock[] = [];
  for (let page = 1; page < 60; page++) {
    const d = await getJson(
      `https://m.stock.naver.com/api/stocks/marketValue/${market}?page=${page}&pageSize=100`,
    );
    for (const s of d.stocks ?? []) {
      out.push({
        code: s.itemCode,
        name: s.stockName,
        market,
        endType: s.stockEndType,
        marketCap: num(s.marketValueRaw) || 0, // KRW
      });
    }
    if (!d.stocks?.length || page * 100 >= d.totalCount) break;
  }
  return out;
}

export async function fetchStockBasic(code: string) {
  const d = await getJson(`https://m.stock.naver.com/api/stock/${code}/basic`);
  return {
    code: d.itemCode as string,
    name: d.stockName as string,
    market: (d.stockExchangeType?.name ?? d.stockExchangeName ?? 'KOSPI') as string,
  };
}

/** Naver chart path: stocks are `item/{code}`, the KOSPI / KOSDAQ indices `index/{code}`. */
const chartPath = (code: string) => (code === 'KOSPI' || code === 'KOSDAQ' ? `index/${code}` : `item/${code}`);

export async function fetchDailyBars(code: string, fromYmd: string): Promise<Bar[]> {
  return fetchChartBars(code, 'day', fromYmd);
}

/** Monthly bars (t = first of the month). Naver serves the full listed history, back to 1990. */
export async function fetchMonthlyBars(code: string, fromYmd = '1980-01-01'): Promise<Bar[]> {
  return fetchChartBars(code, 'month', fromYmd);
}

async function fetchChartBars(code: string, period: 'day' | 'month', fromYmd: string): Promise<Bar[]> {
  const to = compact(kstDate());
  const d = await getJson<any[]>(
    `https://api.stock.naver.com/chart/domestic/${chartPath(code)}/${period}?startDateTime=${compact(fromYmd)}0000&endDateTime=${to}2359`,
  );
  return (d ?? [])
    .map((r) => {
      const c = num(r.closePrice);
      const o = num(r.openPrice) || c;
      const s = String(r.localDate);
      return {
        t: `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`,
        o,
        h: num(r.highPrice) || Math.max(o, c),
        l: num(r.lowPrice) || Math.min(o, c),
        c,
        v: num(r.accumulatedTradingVolume) || 0,
      };
    })
    .filter((b) => b.c > 0);
}

export async function fetchMinuteBars(code: string, from: number, to: number): Promise<MBar[]> {
  const d = await getJson<any[]>(
    `https://api.stock.naver.com/chart/domestic/${chartPath(code)}/minute?startDateTime=${naverStamp(from)}&endDateTime=${naverStamp(to)}`,
  );
  return (d ?? [])
    .map((r) => {
      const c = num(r.currentPrice);
      const o = num(r.openPrice) || c;
      return {
        ts: parseNaverDateTime(String(r.localDateTime)),
        o,
        h: num(r.highPrice) || Math.max(o, c),
        l: num(r.lowPrice) || Math.min(o, c),
        c,
        v: num(r.accumulatedTradingVolume) || 0, // per-minute volume despite the name
      };
    })
    .filter((b) => b.c > 0 && isRegularSession(b.ts));
}

/** Naver also returns Nextrade (NXT) pre/after-market minutes; keep only KRX 09:00-15:30. */
function isRegularSession(ts: number) {
  const m = Math.floor(((ts + 9 * 3600_000) % 86_400_000) / 60_000);
  return m >= 540 && m <= 930;
}

export type Quote = {
  code: string;
  price: number;
  prevClose: number;
  changePct: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  value: number;
  status: string;
};

/** Live quotes, 100 codes per request. */
export async function fetchQuotes(codes: string[]): Promise<Quote[]> {
  const out: Quote[] = [];
  for (let i = 0; i < codes.length; i += 100) {
    const chunk = codes.slice(i, i + 100);
    const d = await getJson(
      `https://polling.finance.naver.com/api/realtime?query=SERVICE_ITEM:${chunk.join(',')}`,
    );
    for (const r of d?.result?.areas?.[0]?.datas ?? []) {
      const price = num(r.nv);
      const prev = num(r.sv);
      out.push({
        code: r.cd,
        price,
        prevClose: prev,
        changePct: prev ? ((price - prev) / prev) * 100 : 0,
        open: num(r.ov),
        high: num(r.hv),
        low: num(r.lv),
        volume: num(r.aq),
        value: num(r.aa),
        status: String(r.ms ?? ''),
      });
    }
  }
  return out;
}

export async function fetchIndex(code: 'KOSPI' | 'KOSDAQ' = 'KOSPI'): Promise<Quote> {
  const d = await getJson(`https://polling.finance.naver.com/api/realtime/domestic/index/${code}`);
  const r = d.datas[0];
  const price = num(r.closePrice);
  const chg = num(r.compareToPreviousClosePrice);
  return {
    code,
    price,
    prevClose: price - chg,
    changePct: num(r.fluctuationsRatio),
    open: num(r.openPrice),
    high: num(r.highPrice),
    low: num(r.lowPrice),
    volume: 0,
    value: 0,
    status: String(r.marketStatus ?? ''),
  };
}

export type FinancePeriod = { key: string; title: string; consensus: boolean };
export type Finance = { periods: FinancePeriod[]; rows: Record<string, (number | null)[]> };

/** Naver's financial summary: 3-4 years annual or 5 quarters (+ the consensus period). */
export async function fetchFinance(code: string, type: 'annual' | 'quarter'): Promise<Finance & { summary: string | null }> {
  const d = await getJson(`https://m.stock.naver.com/api/stock/${code}/finance/${type}`);
  const fi = d?.financeInfo;
  const periods: FinancePeriod[] = (fi?.trTitleList ?? []).map((t: any) => ({
    key: String(t.key),
    title: String(t.title),
    consensus: t.isConsensus === 'Y',
  }));
  const rows: Record<string, (number | null)[]> = {};
  for (const r of fi?.rowList ?? []) {
    rows[r.title] = periods.map((p) => {
      const v = r.columns?.[p.key]?.value;
      const n = num(v);
      return v == null || v === '-' || !Number.isFinite(n) ? null : n;
    });
  }
  const cs = d?.corporationSummary;
  const summary = cs ? [cs.comment1, cs.comment2, cs.comment3].filter(Boolean).join(' ') : null;
  return { periods, rows, summary };
}

export async function fetchIntegration(code: string) {
  const d = await getJson(`https://m.stock.naver.com/api/stock/${code}/integration`);
  const info = Object.fromEntries((d?.totalInfos ?? []).map((t: any) => [t.code, t.value]));
  const pct = (v: unknown) => (v == null ? null : num(String(v).replace('%', '')));
  return {
    industryCode: d?.industryCode != null ? Number(d.industryCode) : null,
    cnsEps: info.cnsEps != null ? num(String(info.cnsEps).replace('원', '')) : null,
    per: info.per != null ? num(String(info.per).replace('배', '')) : null,
    pbr: info.pbr != null ? num(String(info.pbr).replace('배', '')) : null,
    dividendYield: pct(info.dividendYieldRatio),
    foreignRate: pct(info.foreignRate),
  };
}

/** Daily net buying (shares) by foreigners / institutions / individuals. */
export async function fetchInvestorTrend(code: string, days = 20) {
  const d = await getJson<any[]>(`https://m.stock.naver.com/api/stock/${code}/trend?pageSize=${days}`);
  return (d ?? []).map((r) => ({
    date: String(r.bizdate),
    foreign: num(r.foreignerPureBuyQuant) || 0,
    institution: num(r.organPureBuyQuant) || 0,
    individual: num(r.individualPureBuyQuant) || 0,
    foreignHold: num(String(r.foreignerHoldRatio ?? '').replace('%', '')),
  }));
}

export async function fetchIndustryGroups(): Promise<{ no: number; name: string }[]> {
  const out: { no: number; name: string }[] = [];
  for (let page = 1; page < 10; page++) {
    const d = await getJson(`https://m.stock.naver.com/api/stocks/industry?page=${page}&pageSize=100`);
    for (const g of d?.groups ?? []) out.push({ no: Number(g.no), name: String(g.name) });
    if (!d?.groups?.length || out.length >= (d.totalCount ?? 0)) break;
  }
  return out;
}

export async function fetchIndexDaily(code: 'KOSPI' | 'KOSDAQ', fromYmd: string) {
  const to = compact(kstDate());
  const d = await getJson<any[]>(
    `https://api.stock.naver.com/chart/domestic/index/${code}/day?startDateTime=${compact(fromYmd)}0000&endDateTime=${to}2359`,
  );
  return (d ?? []).map((r) => ({ t: String(r.localDate), c: num(r.closePrice) })).filter((r) => r.c > 0);
}

export async function fetchOrderbook(code: string) {
  const d = await getJson(`https://m.stock.naver.com/api/stock/${code}/askingPrice`);
  const map = (rows: any[]) => (rows ?? []).map((r) => ({ price: num(r.price), qty: num(r.count) }));
  return {
    asks: map(d.sellInfo), // highest first
    bids: map(d.buyInfos), // highest first
    totalAsk: num(d.totalSell),
    totalBid: num(d.totalBuy),
  };
}

/** USD/KRW (Hana Bank posted rate via Naver). */
export async function fetchUsdKrw(): Promise<{ rate: number; at: string | null }> {
  const r = await getJson<any>('https://api.stock.naver.com/marketindex/exchange/FX_USDKRW');
  const rate = num(r?.exchangeInfo?.closePrice);
  if (!(rate > 0)) throw new Error('no fx rate');
  return { rate, at: r?.exchangeInfo?.localTradedAt ?? null };
}
