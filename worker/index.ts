// Background worker: polls Naver, maintains bars, runs the strategy, writes alerts.
// The Next.js dashboard picks everything up through Postgres LISTEN/NOTIFY.
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { notify, pool, q } from '../lib/db';
import { isAfterClose, isIntradayWindow, isMarketHours, isWeekday, kstDate, kstMinutes } from '../lib/kst';
import { fetchIndex, fetchMarketList, fetchQuotes, type Quote } from '../lib/naver';
import { getSettings, type Settings } from '../lib/settings';
import { dartKey } from '../lib/dart';
import { refreshFundamentals, rescore, syncReferenceData, updateSectorStats } from '../lib/fundStore';
import { sizePosition } from '../lib/sizing';
import { completedBars, evaluateDailyWeekly, evaluateIntraday, type IntradayEvent } from '../lib/strategy';
import {
  alertSource,
  getCandidateCodes,
  getState,
  loadDaily,
  loadMinutes,
  setState,
  syncDaily,
  syncMinutes,
} from '../lib/store';

// Logs go to the terminal and to logs/worker.log (so crashes can be diagnosed afterwards).
const LOG_FILE = path.join(process.cwd(), 'logs', 'worker.log');
fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
const log = (...a: unknown[]) => {
  const line = `${new Date().toISOString()} ${a.map((x) => (x instanceof Error ? x.stack : String(x))).join(' ')}`;
  console.log(new Date().toLocaleTimeString('en-AU', { hour12: false }), ...a);
  try {
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch {}
};

// Never let one bad request take the scanner down during market hours.
process.on('unhandledRejection', (e) => log('UNHANDLED REJECTION:', e));
process.on('uncaughtException', (e) => log('UNCAUGHT EXCEPTION:', e));
pool.on('error', (e) => log('pg pool error:', e));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

async function mapLimit<T>(items: T[], limit: number, fn: (item: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    }),
  );
}

async function ensureSchema() {
  const sql = fs.readFileSync(path.join(process.cwd(), 'db', 'schema.sql'), 'utf8');
  await pool.query(sql);
}

// ---------------------------------------------------------------- universe

/** Loads every listed KOSPI + KOSDAQ stock; only the markets in Settings are scanned (active). */
async function refreshUniverse(s: Settings) {
  for (const market of ['KOSPI', 'KOSDAQ'] as const) {
    // Naver sorts by live market cap, so during trading a stock can appear on two pages: dedupe.
    const list = [
      ...new Map(
        (await fetchMarketList(market)).filter((x) => x.endType === 'stock').map((x) => [x.code, x]),
      ).values(),
    ];
    const scanned = s.markets.includes(market);
    log(`Universe: ${list.length} ${market} stocks${scanned ? ' (scanned)' : ' (listed only)'}`);
    if (!list.length) continue;
    await q(
      `insert into stocks (code, name, market, active, listed, market_cap, updated_at)
       select u.code, u.name, $3, $4, true, u.cap, now()
       from unnest($1::text[], $2::text[], $5::float8[]) as u(code, name, cap)
       on conflict (code) do update set name = excluded.name, market = excluded.market,
         active = excluded.active, listed = true, market_cap = excluded.market_cap, updated_at = now()`,
      [list.map((x) => x.code), list.map((x) => x.name), market, scanned, list.map((x) => x.marketCap)],
    );
    await q(
      `update stocks set active = false, listed = false where market = $1 and not (code = any($2::text[]))`,
      [market, list.map((x) => x.code)],
    );
  }
  await setState('universe_date', kstDate());
}

// ---------------------------------------------------------------- alerts

async function createAlert(a: {
  code: string;
  kind: 'swing' | 'watch' | 'entry' | 'sniper';
  tf: string;
  barTime: Date;
  price: number;
  ema9: number | null;
  atr: number | null;
  message: string;
  s: Settings;
}) {
  // Gate: only filtered D+W setups and the watchlist may alert; sniper pings only for sniper
  // setups and the sniper watchlist.
  const source = await alertSource(a.code, a.s, a.kind === 'sniper');
  if (!source) return;
  const size =
    a.atr != null
      ? sizePosition({ entry: a.price, atr: a.atr, equityKrw: a.s.equityKrw, riskPct: a.s.riskPct, atrMult: a.s.atrMult })
      : null;
  const rows = await q<{ id: number }>(
    `insert into alerts (code, kind, tf, bar_time, price, ema9, atr, stop, shares, risk_krw, message, source)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     on conflict (code, kind, tf, bar_time) do nothing
     returning id`,
    [a.code, a.kind, a.tf, a.barTime.toISOString(), a.price, a.ema9, a.atr, size?.stop ?? null, size?.shares ?? null, size?.riskKrw ?? null, a.message, source],
  );
  if (rows[0]) {
    log(`ALERT ${a.kind.toUpperCase()} ${a.code} [${a.tf}] ${a.message}`);
    await notify('alerts', String(rows[0].id));
  }
}

// ---------------------------------------------------------------- daily / weekly

async function evaluateDailyCode(code: string, s: Settings, prev: { confluence: boolean | null } | undefined, silent: boolean) {
  const r = evaluateDailyWeekly(await loadDaily(code), s.atrPeriod);
  if (!r) return;
  await q(
    `insert into setups (code, as_of, close, avg_value, d_ema9, d_ema20, d_ema50, d_atr,
                         w_as_of, w_close, w_ema9, w_ema20, w_ema50,
                         daily_ok, weekly_ok, d_stack, w_stack, confluence, w_atr, w_above, d_ema9_prev, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21, now())
     on conflict (code) do update set
       as_of = excluded.as_of, close = excluded.close, avg_value = excluded.avg_value,
       d_ema9 = excluded.d_ema9, d_ema20 = excluded.d_ema20, d_ema50 = excluded.d_ema50, d_atr = excluded.d_atr,
       w_as_of = excluded.w_as_of, w_close = excluded.w_close, w_ema9 = excluded.w_ema9,
       w_ema20 = excluded.w_ema20, w_ema50 = excluded.w_ema50,
       daily_ok = excluded.daily_ok, weekly_ok = excluded.weekly_ok, d_stack = excluded.d_stack,
       w_stack = excluded.w_stack, confluence = excluded.confluence, w_atr = excluded.w_atr,
       w_above = excluded.w_above, d_ema9_prev = excluded.d_ema9_prev, updated_at = now()`,
    [code, r.asOf, r.close, r.avgValue, r.dEma9, r.dEma20, r.dEma50, r.dAtr, r.wAsOf, r.wClose, r.wEma9, r.wEma20, r.wEma50, r.dailyOk, r.weeklyOk, r.dStack, r.wStack, r.confluence, r.wAtr, r.wAbove, r.dEma9Prev],
  );

  // New D+W confluence -> swing alert (createAlert applies your D+W filter).
  if (!silent && r.confluence && prev && !prev.confluence) {
    await createAlert({
      code,
      kind: 'swing',
      tf: 'D',
      barTime: new Date(`${r.asOf}T15:30:00+09:00`),
      price: r.close,
      ema9: r.dEma9,
      atr: r.dAtr,
      message: `Daily + weekly now closed above 9 EMA (close ${fmt(r.close)}, D-EMA9 ${fmt(r.dEma9!)}). Watch the 5m/10m for an entry.`,
      s,
    });
  }
}

async function dailyScan(s: Settings, opts: { silent: boolean }) {
  const codes = (
    await q<{ code: string }>(
      `select code from stocks where active union select code from watchlist union select code from sniper_watchlist`,
    )
  ).map((r) => r.code);
  const prevRows = new Map(
    (await q<{ code: string; confluence: boolean | null }>(`select code, confluence from setups`)).map((r) => [r.code, r]),
  );
  const silent = opts.silent || prevRows.size === 0;
  log(`Daily scan: syncing ${codes.length} stocks${silent ? ' (first run, no swing alerts)' : ''}...`);

  let done = 0;
  await mapLimit(codes, 4, async (code) => {
    try {
      await syncDaily(code);
      await evaluateDailyCode(code, s, prevRows.get(code), silent);
    } catch (e) {
      log(`  daily ${code} failed: ${errMsg(e)}`);
    }
    if (++done % 100 === 0) log(`  ${done}/${codes.length}`);
  });

  const [c] = await q(`select count(*) filter (where confluence) as n from setups`);
  log(`Daily scan done: ${c.n} stocks with daily + weekly confluence`);
  await setState('daily_scan_at', new Date().toISOString());
  if (isAfterClose() || !isWeekday()) await setState('daily_scan_date', kstDate());
  await notify('setups');
}

// ---------------------------------------------------------------- intraday

async function intradayCode(code: string, s: Settings) {
  await syncMinutes(code);
  const minute = await loadMinutes(code);
  const now = Date.now();
  const intraday: Record<string, unknown> = {};

  for (const tf of s.entryTimeframes) {
    const bars = completedBars(minute, tf, now);
    // Evaluate the latest session that has bars, so states carry over until the next open.
    const today = bars.length ? kstDate(bars[bars.length - 1].ts) : kstDate();
    const r = evaluateIntraday(bars, today, s);
    intraday[tf] = { state: r.state, ema9: r.ema9, atr: r.atr, close: r.close, barEnd: r.barEnd };

    for (const ev of r.events) {
      // Only ping for the bar that just closed (cycle runs every minute), so a restart
      // mid-session doesn't replay a burst of older setups.
      if (now - ev.end > 150_000) continue;
      await createAlert({
        code,
        kind: ev.kind,
        tf: String(tf),
        barTime: new Date(ev.ts),
        price: ev.close,
        ema9: ev.ema9,
        atr: ev.atr,
        message: describe(ev, tf, s),
        s,
      });
    }
  }

  await q(
    `insert into setups (code, intraday, updated_at) values ($1, $2, now())
     on conflict (code) do update set intraday = excluded.intraday, updated_at = now()`,
    [code, JSON.stringify(intraday)],
  );
}

function describe(ev: IntradayEvent, tf: number, s: Settings) {
  if (ev.kind === 'watch') {
    return `Closing above 9 EMA on ${tf}m (${s.aboveBars} bars, close ${fmt(ev.close)} vs EMA ${fmt(ev.ema9)}). Wait for the pullback.`;
  }
  if (ev.kind === 'sniper') {
    return `Sniper: ${tf}m dipped to 9 EMA (low ${fmt(ev.low)}, EMA ${fmt(ev.ema9)}) and closed above at ${fmt(ev.close)}.`;
  }
  return `Pulled back to 9 EMA on ${tf}m (low ${fmt(ev.low)}, EMA ${fmt(ev.ema9)}, close ${fmt(ev.close)}). Entry zone.`;
}

async function intradayCycle(s: Settings) {
  const codes = await getCandidateCodes(s);
  const started = Date.now();
  await mapLimit(codes, 4, async (code) => {
    try {
      await intradayCode(code, s);
    } catch (e) {
      log(`  intraday ${code} failed: ${errMsg(e)}`);
    }
  });
  await notify('setups');
  return { n: codes.length, ms: Date.now() - started };
}

// ---------------------------------------------------------------- quotes

async function upsertQuotes(rows: Quote[]) {
  if (!rows.length) return;
  await q(
    `insert into quotes (code, price, prev_close, change_pct, open, high, low, volume, value, status, updated_at)
     select u.*, now() from unnest($1::text[], $2::float8[], $3::float8[], $4::float8[], $5::float8[], $6::float8[],
                                   $7::float8[], $8::float8[], $9::float8[], $10::text[])
       as u(code, price, prev_close, change_pct, open, high, low, volume, value, status)
     on conflict (code) do update set price = excluded.price, prev_close = excluded.prev_close,
       change_pct = excluded.change_pct, open = excluded.open, high = excluded.high, low = excluded.low,
       volume = excluded.volume, value = excluded.value, status = excluded.status, updated_at = now()`,
    [
      rows.map((r) => r.code), rows.map((r) => r.price), rows.map((r) => r.prevClose), rows.map((r) => r.changePct),
      rows.map((r) => r.open), rows.map((r) => r.high), rows.map((r) => r.low), rows.map((r) => r.volume),
      rows.map((r) => r.value), rows.map((r) => r.status),
    ],
  );
}

async function quoteCycle(s: Settings) {
  const codes = new Set(await getCandidateCodes(s));
  const focus = await getState('focus');
  if (focus) codes.add(focus);
  // open positions always get live prices (for P&L and stop/target checks)
  for (const r of await q<{ code: string }>(`select distinct code from positions where closed_at is null`)) codes.add(r.code);
  const rows = await fetchQuotes([...codes]);
  rows.push(await fetchIndex('KOSPI'));
  if (s.markets.includes('KOSDAQ')) rows.push(await fetchIndex('KOSDAQ'));
  await upsertQuotes(rows);
  await notify('quotes');
}

// ---------------------------------------------------------------- fundamentals

let fundamentalsRunning = false;

/** Scores every liquid scanned stock + the watchlist. Runs once a day (after the close). */
async function fundamentalsJob(s: Settings) {
  if (fundamentalsRunning) return;
  fundamentalsRunning = true;
  try {
    const started = Date.now();
    try {
      const r = await syncReferenceData();
      log(`Fundamentals: reference data (${r.corps} DART companies, ${r.sectors} sectors)`);
    } catch (e) {
      log('Fundamentals: reference data failed:', e);
    }
    const codes = (
      await q<{ code: string }>(
        `select s.code from setups s join stocks st on st.code = s.code
         where st.active and s.avg_value >= $1 and s.close >= $2
         union select code from watchlist union select code from sniper_watchlist`,
        [s.minAvgValueKrw, s.minPrice],
      )
    ).map((r) => r.code);
    log(`Fundamentals: scoring ${codes.length} stocks${dartKey() ? '' : ' (no OpenDart_API key: FCF/buybacks skipped)'}...`);
    let done = 0;
    let failed = 0;
    await mapLimit(codes, 3, async (code) => {
      try {
        await refreshFundamentals(code);
      } catch (e) {
        failed++;
        if (failed <= 5) log(`  fundamentals ${code} failed: ${errMsg(e)}`);
      }
      if (++done % 100 === 0) log(`  ${done}/${codes.length}`);
    });
    await updateSectorStats();
    for (const code of codes) await rescore(code).catch(() => {});
    const [t] = await q(
      `select count(*) filter (where tier = 1) as t1, count(*) filter (where tier = 2) as t2,
              count(*) filter (where tier = 3) as t3 from fundamentals`,
    );
    log(`Fundamentals done in ${Math.round((Date.now() - started) / 1000)}s: Tier 1 ${t.t1}, Tier 2 ${t.t2}, Tier 3 ${t.t3}${failed ? `, ${failed} failed` : ''}`);
    await setState('fundamentals_date', kstDate());
    await notify('setups');
  } finally {
    fundamentalsRunning = false;
  }
}

/** Prices for every listed stock (for the "All stocks" tab). */
async function allQuotesCycle() {
  const codes = (await q<{ code: string }>(`select code from stocks where listed`)).map((r) => r.code);
  await upsertQuotes(await fetchQuotes(codes));
  await notify('quotes');
}

// ---------------------------------------------------------------- loops

async function allQuotesLoop() {
  for (;;) {
    try {
      await allQuotesCycle();
    } catch (e) {
      log(`all-quotes failed: ${errMsg(e)}`);
    }
    await sleep(isMarketHours() ? 30_000 : 15 * 60_000);
  }
}

async function quotesLoop() {
  for (;;) {
    try {
      await quoteCycle(await getSettings());
    } catch (e) {
      log(`quotes failed: ${errMsg(e)}`);
    }
    await sleep(isMarketHours() ? 5_000 : 60_000);
  }
}

async function intradayLoop() {
  for (;;) {
    const started = Date.now();
    if (isIntradayWindow()) {
      try {
        const r = await intradayCycle(await getSettings());
        log(`Intraday scan: ${r.n} stocks in ${(r.ms / 1000).toFixed(1)}s`);
      } catch (e) {
        log(`intraday failed: ${errMsg(e)}`);
      }
    }
    await sleep(Math.max(5_000, 60_000 - (Date.now() - started)));
  }
}

async function scheduleLoop() {
  for (;;) {
    await sleep(60_000);
    try {
      const s = await getSettings();
      const today = kstDate();
      if (isWeekday() && kstMinutes() >= 8 * 60 + 30 && (await getState('universe_date')) !== today) {
        await refreshUniverse(s);
      }
      if (isWeekday() && isAfterClose() && kstMinutes() >= 15 * 60 + 40 && (await getState('daily_scan_date')) !== today) {
        await dailyScan(s, { silent: false });
      }
      // Fundamentals once a day, after the close (financials + flows settle by then).
      if (isAfterClose() && kstMinutes() >= 16 * 60 && (await getState('fundamentals_date')) !== today) {
        void fundamentalsJob(s);
      }
    } catch (e) {
      log(`schedule failed: ${errMsg(e)}`);
    }
  }
}

/** Instant reaction when you add a stock to the watchlist or change settings in the dashboard. */
async function listen() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  client.on('error', (e) => log(`listener error: ${errMsg(e)}`));
  client.on('notification', async (m) => {
    try {
      const s = await getSettings();
      if (m.channel === 'watchlist' && m.payload) {
        await syncDaily(m.payload);
        await evaluateDailyCode(m.payload, s, undefined, true);
        if (isIntradayWindow()) await intradayCode(m.payload, s);
        await quoteCycle(s);
        await refreshFundamentals(m.payload).catch((e) => log(`fundamentals ${m.payload} failed: ${errMsg(e)}`));
        await notify('setups');
      }
      if (m.channel === 'positions') await quoteCycle(s);
      if (m.channel === 'rescan') {
        await refreshUniverse(s);
        await dailyScan(s, { silent: true });
      }
    } catch (e) {
      log(`${m.channel} handler failed: ${errMsg(e)}`);
    }
  });
  await client.connect();
  await client.query('LISTEN watchlist; LISTEN rescan; LISTEN positions;');
}

async function main() {
  if (!process.env.DATABASE_URL || process.env.DATABASE_URL.includes('YOUR_PASSWORD')) {
    console.error('Set DATABASE_URL in .env first (your Postgres password).');
    process.exit(1);
  }
  await ensureSchema();
  const s = await getSettings();
  log(`Worker starting. Markets: ${s.markets.join(', ')}, entry TFs: ${s.entryTimeframes.join('m, ')}m`);

  const [{ n }] = await q(
    `select count(*) as n from stocks where listed and market = 'KOSDAQ' and market_cap is not null`,
  );
  if (!n || (await getState('universe_date')) !== kstDate()) {
    try {
      await refreshUniverse(s);
    } catch (e) {
      log('universe refresh failed (continuing with the existing list):', e);
    }
  }

  await listen();
  quotesLoop();
  allQuotesLoop();
  await dailyScan(s, { silent: false });
  if (!isIntradayWindow()) {
    // Fill in 5m/10m states from the last session so the table isn't blank.
    // Bars are old, so this can't fire alerts.
    const r = await intradayCycle(s);
    log(`Loaded last-session ${s.entryTimeframes.join('/')}m states for ${r.n} stocks`);
  }
  intradayLoop();
  scheduleLoop();

  // First run (or a stale table): score now in the background instead of waiting for the close.
  const [{ n: scored }] = await q(`select count(*) as n from fundamentals where tier is not null`);
  if (scored < 50) void fundamentalsJob(s);
}

main().catch((e) => {
  log('worker startup failed, retrying in 30s:', e);
  setTimeout(() => main().catch((e2) => log('retry failed:', e2)), 30_000);
});
