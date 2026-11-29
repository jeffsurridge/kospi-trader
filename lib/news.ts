// News catalyst scan: recent Naver headlines for a stock, rated by Gemini (Google AI Studio key).
// On demand only; the last result per stock is kept in memory until the server restarts.
import { q } from './db';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
// Tried in order. On the free tier a model sometimes stalls or answers "high demand" (503), and each
// has a daily cap (429), so a scan moves on to the next one. A model that stalls or is overloaded is
// skipped for a while. With the prompt below, 3.5 Flash Lite reads the news about as well as Flash
// and answers in ~3s, so it goes first. Override the first choice with GEMINI_MODEL in .env.
const MODELS = [process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.5-flash'].filter(
  (m, i, a) => a.indexOf(m) === i,
);
const STALL_MS = 20_000;
const SKIP_AFTER_STALL_MS = 10 * 60_000;
const MAX_HEADLINES = 15;

export type Sentiment = 'positive' | 'negative' | 'neutral';

export type NewsItem = {
  title: string; // Korean original
  title_en: string;
  office: string;
  at: string; // ISO, KST
  url: string;
  sentiment: Sentiment;
  relevant: boolean; // about this company (vs. general sector/market news)
};

export type NewsScan = {
  code: string;
  sentiment: Sentiment;
  confidence: 'high' | 'medium' | 'low';
  catalyst: string; // e.g. "Acquisition", "Earnings beat", "None"
  summary: string;
  items: NewsItem[];
  scanned_at: string;
  model: string;
};

type RawItem = { title: string; body: string; office: string; at: string; url: string };

const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();

/** "202611271456" (KST) -> ISO string */
const naverTime = (s: string) =>
  `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:00+09:00`;

async function fetchHeadlines(code: string): Promise<RawItem[]> {
  const res = await fetch(`https://m.stock.naver.com/api/news/stock/${code}?pageSize=${MAX_HEADLINES}&page=1`, {
    headers: { 'User-Agent': UA, Referer: 'https://m.stock.naver.com/' },
    signal: AbortSignal.timeout(10_000),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Naver news HTTP ${res.status}`);
  const groups = (await res.json()) as { items?: any[] }[];
  // Each group is a cluster of articles on the same story; the first item represents it.
  return (groups ?? [])
    .map((g) => g.items?.[0])
    .filter(Boolean)
    .slice(0, MAX_HEADLINES)
    .map((it) => ({
      title: decode(String(it.titleFull ?? it.title ?? '')),
      body: decode(String(it.body ?? '')).slice(0, 300),
      office: String(it.officeName ?? ''),
      at: naverTime(String(it.datetime ?? '')),
      url: String(it.mobileNewsUrl ?? `https://n.news.naver.com/mnews/article/${it.officeId}/${it.articleId}`),
    }));
}

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    sentiment: { type: 'STRING', enum: ['positive', 'negative', 'neutral'] },
    confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
    catalyst: { type: 'STRING' },
    summary: { type: 'STRING' },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          i: { type: 'INTEGER' },
          sentiment: { type: 'STRING', enum: ['positive', 'negative', 'neutral'] },
          relevant: { type: 'BOOLEAN' },
          title_en: { type: 'STRING' },
        },
        required: ['i', 'sentiment', 'relevant', 'title_en'],
      },
    },
  },
  required: ['sentiment', 'confidence', 'catalyst', 'summary', 'items'],
};

// The rules are spelled out so the cheaper Flash Lite model makes the same calls as Flash
// (tested side by side on stocks with positive, negative and market-only news).
function prompt(name: string, nameEn: string | null, code: string, items: RawItem[]) {
  const list = items.map((it, i) => `[${i}] ${it.at.slice(0, 16)} KST · ${it.office}\n${it.title}\n${it.body}`).join('\n\n');
  const kstToday = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  return `You screen Korean stock news for a short-term swing trader. Be strict and sceptical: the trader uses your rating to decide whether this stock has its OWN catalyst, separate from the market.

Stock: ${name}${nameEn ? ` (English name: ${nameEn})` : ''}, code ${code}, listed in Korea. Today is ${kstToday} (KST).

Recent Naver Finance headlines for this stock, newest first, each with a snippet:

${list}

STEP 1 - For each headline [i] decide "relevant":
- true if the article is mainly about THIS company: its deals, contracts, earnings, guidance, products, financing, shareholders, management, legal issues, a broker note on it, or its own share price move (e.g. "${name} surges after-hours").
- false for market wrap-ups, index/FX moves, sector or theme round-ups, and articles mainly about another company, even if they mention this company or its sector in passing.

STEP 2 - "sentiment" of each headline for THIS stock over the next days to weeks:
- positive: supply contracts, earnings beat or guidance raise, buyback or share cancellation (자사주 매입/소각), accretive M&A, approvals or licences, target price raise or upgrade, big new customer.
- negative: rights offering (유상증자), convertible or exchangeable bonds (CB/EB/BW), block sale or major shareholder selling (블록딜, 지분 매각, 오버행), earnings miss or loss widening, guidance cut, downgrade, lawsuit, regulator sanction, embezzlement or governance problems, trading halt, delisting risk.
- neutral: target price CUT but rating kept at Buy (mixed); dividends of any size, dividend payment or record dates (the price already adjusted on the ex-dividend date, so a payout is NOT a catalyst); donations, CSR, awards, employee bonuses, events, executive reshuffles; product showcases without a revenue figure; anything not relevant (market, sector, other companies).

STEP 3 - "title_en": a short, plain English translation for RELEVANT headlines only. For non-relevant headlines return "" (empty string). Use the company's English name${nameEn ? ` ("${nameEn}", shortened naturally, e.g. drop "Co., Ltd.")` : ''}. Keep brand and person names as the article romanises them; if unsure, keep the Korean.

STEP 4 - Overall read, based ONLY on relevant headlines:
- If no relevant headline is material (only market/sector news, or only neutral items): sentiment "neutral", confidence "low", catalyst "None (market move)" when the headlines show the market or sector moving, otherwise "None".
- If positives and negatives are both material: choose the one that matters more for the price, confidence at most "medium", and mention both in the summary.
- confidence "high" only for a fresh (last few days), material company event reported by several outlets or by the company itself.
- catalyst: 1-4 words naming the company-specific event (e.g. "Acquisition", "Supply contract", "Earnings miss", "CB issuance", "Block sale", "Target price cut"). Never "Sector rotation" or "Market rally".
- summary: at most 2 sentences, under 45 words, stating what happened and why it matters for the price. Say plainly if there is no company-specific news.

Rules: only use facts in the headlines and snippets; don't invent sources (증권가 = Korean brokerages).

Money: 1억원 = ₩100 million and 1조원 = ₩1 trillion. Divide 억 amounts by 10 to get billions: 3900억원 = ₩390bn (NOT 3900 billion), 70억 = ₩7bn, 1.2조원 = ₩1.2tn. Always write amounts as ₩390bn / ₩7bn / ₩1.2tn.`;
}

// Kept on globalThis so it survives Next.js dev-server module reloads between requests.
const stalledAt = ((globalThis as unknown as { __newsStalled?: Map<string, number> }).__newsStalled ??= new Map());

async function askGemini(text: string): Promise<{ out: any; model: string }> {
  const key = process.env.GoogleAi_Studio ?? process.env.GEMINI_API_KEY;
  if (!key) throw new Error('No Google AI Studio key: add GoogleAi_Studio=... to .env');
  // Models that stalled recently go to the back of the queue instead of being dropped.
  const fresh = (m: string) => Date.now() - (stalledAt.get(m) ?? 0) > SKIP_AFTER_STALL_MS;
  const order = [...MODELS.filter(fresh), ...MODELS.filter((m) => !fresh(m))];
  let lastErr: unknown;
  for (const [n, model] of order.entries()) {
    const last = n === order.length - 1;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return { out: await callModel(key, model, text, last ? 90_000 : STALL_MS), model };
      } catch (e) {
        lastErr = e;
        const busy = e instanceof Error && /high demand|overloaded|\(HTTP 503\)/i.test(e.message);
        const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
        if (busy || timedOut) stalledAt.set(model, Date.now());
        // "High demand" is often momentary: one quick retry before moving on.
        if (busy && attempt === 0) {
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        break;
      }
    }
  }
  if (lastErr instanceof Error && lastErr.name === 'TimeoutError') throw new Error('Gemini did not respond in time, try again');
  throw lastErr;
}

async function callModel(key: string, model: string, text: string, timeoutMs: number) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: SCHEMA,
        temperature: 0.2,
        thinkingConfig: { thinkingLevel: 'low' },
      },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = `${body?.error?.message ?? 'error'} (HTTP ${res.status})`;
    if (res.status === 429) throw new Error(`Gemini free-tier limit reached, try again in a minute (${msg})`);
    throw new Error(`Gemini: ${msg}`);
  }
  const out = body?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? '').join('') ?? '';
  return JSON.parse(out);
}

const g = globalThis as unknown as { __newsCache?: Map<string, NewsScan> };
const cache = (g.__newsCache ??= new Map());

export const cachedNews = (code: string) => cache.get(code) ?? null;

export async function scanNews(code: string): Promise<NewsScan> {
  const [row] = await q<{ name: string; name_en: string | null }>(`select name, name_en from stocks where code = $1`, [code]);
  const name = row?.name ?? code;
  const raw = await fetchHeadlines(code);
  const base = { code, scanned_at: new Date().toISOString() };

  if (!raw.length) {
    const empty: NewsScan = {
      ...base,
      model: '',
      sentiment: 'neutral',
      confidence: 'low',
      catalyst: 'None',
      summary: 'No recent news on Naver for this stock.',
      items: [],
    };
    cache.set(code, empty);
    return empty;
  }

  const { out: r, model } = await askGemini(prompt(name, row?.name_en ?? null, code, raw));
  const byI = new Map<number, any>((r.items ?? []).map((x: any) => [Number(x.i), x]));
  const items: NewsItem[] = raw.map((it, i) => {
    const relevant = byI.get(i)?.relevant === true;
    return {
      title: it.title,
      title_en: relevant ? (byI.get(i)?.title_en ?? '') : '',
      office: it.office,
      at: it.at,
      url: it.url,
      sentiment: relevant ? (byI.get(i)?.sentiment ?? 'neutral') : 'neutral',
      relevant,
    };
  });

  let sentiment: Sentiment = r.sentiment ?? 'neutral';
  let confidence: NewsScan['confidence'] = r.confidence ?? 'low';
  let catalyst: string = r.catalyst || 'None';
  // Checks applied whatever the model says: a green/red rating needs at least one rated headline
  // that is actually about the company, and "no catalyst" is never a confident call.
  if (!items.some((it) => it.relevant && it.sentiment !== 'neutral')) {
    sentiment = 'neutral';
    if (!/^none/i.test(catalyst)) catalyst = 'None (market move)';
  }
  if (/^none/i.test(catalyst)) confidence = 'low';

  const scan: NewsScan = { ...base, model, sentiment, confidence, catalyst, summary: r.summary ?? '', items };
  cache.set(code, scan);
  return scan;
}
