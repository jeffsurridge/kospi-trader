// Read/write helpers shared by the worker and the API routes.
import { q } from './db';
import { eligibleSql, SETUP_JOINS, sniperSql } from './eligibility';
import type { Settings } from './settings';
import { addDays, isIntradayWindow, kstDate } from './kst';
import { fetchDailyBars, fetchMinuteBars, fetchStockBasic, type Bar, type MBar } from './naver';

export async function upsertDaily(code: string, bars: Bar[]) {
  if (!bars.length) return;
  await q(
    `insert into daily_bars (code, d, o, h, l, c, v)
     select $1, u.* from unnest($2::date[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::float8[])
       as u(d, o, h, l, c, v)
     on conflict (code, d) do update set o = excluded.o, h = excluded.h, l = excluded.l, c = excluded.c, v = excluded.v`,
    [code, bars.map((b) => b.t), bars.map((b) => b.o), bars.map((b) => b.h), bars.map((b) => b.l), bars.map((b) => b.c), bars.map((b) => b.v)],
  );
}

export async function upsertMinute(code: string, bars: MBar[]) {
  if (!bars.length) return;
  await q(
    `insert into minute_bars (code, ts, o, h, l, c, v)
     select $1, u.* from unnest($2::timestamptz[], $3::float8[], $4::float8[], $5::float8[], $6::float8[], $7::float8[])
       as u(ts, o, h, l, c, v)
     on conflict (code, ts) do update set o = excluded.o, h = excluded.h, l = excluded.l, c = excluded.c, v = excluded.v`,
    [code, bars.map((b) => new Date(b.ts).toISOString()), bars.map((b) => b.o), bars.map((b) => b.h), bars.map((b) => b.l), bars.map((b) => b.c), bars.map((b) => b.v)],
  );
}

/** Fetch daily history: ~3 years the first time, then just the last couple of weeks. */
export async function syncDaily(code: string, opts: { onlyIfStale?: boolean } = {}) {
  const [{ last }] = await q<{ last: string | null }>(`select max(d) as last from daily_bars where code = $1`, [code]);
  const today = kstDate();
  if (opts.onlyIfStale && last && last >= today) return;
  const from = last ? addDays(last, -14) : addDays(today, -3 * 365);
  await upsertDaily(code, await fetchDailyBars(code, from));
}

export async function loadDaily(code: string): Promise<Bar[]> {
  return q<Bar>(
    `select to_char(d, 'YYYY-MM-DD') as t, o, h, l, c, v from daily_bars
     where code = $1 and d > current_date - 1200 order by d`,
    [code],
  );
}

/** Fetch minute bars: 6 days back the first time, then only what's new. */
export async function syncMinutes(code: string, opts: { maxAgeMs?: number } = {}) {
  const [{ last }] = await q<{ last: Date | null }>(`select max(ts) as last from minute_bars where code = $1`, [code]);
  const now = Date.now();
  if (opts.maxAgeMs != null && last) {
    const age = now - last.getTime();
    if (age < opts.maxAgeMs || (!isIntradayWindow() && age < 18 * 3600_000)) return;
  }
  const from = last && now - last.getTime() < 3 * 86_400_000 ? last.getTime() - 2 * 60_000 : now - 6 * 86_400_000;
  await upsertMinute(code, await fetchMinuteBars(code, from, now + 60_000));
}

/**
 * Stored minute bars for the last `days` days. Naver only serves ~6 trading days of minutes, but we
 * keep everything we've fetched, so the history grows the longer a stock is tracked.
 */
export async function loadMinutes(code: string, days = 8): Promise<MBar[]> {
  const rows = await q<{ ts: Date; o: number; h: number; l: number; c: number; v: number }>(
    `select ts, o, h, l, c, v from minute_bars where code = $1 and ts > now() - make_interval(days => $2) order by ts`,
    [code, days],
  );
  return rows.map((r) => ({ ...r, ts: r.ts.getTime() }));
}

/** Make sure a stock row exists (for watchlist adds outside the scanned universe). */
export async function ensureStock(code: string) {
  const rows = await q(`select code from stocks where code = $1`, [code]);
  if (rows.length) return true;
  const b = await fetchStockBasic(code);
  if (!b?.name) return false;
  await q(
    `insert into stocks (code, name, market, active) values ($1, $2, $3, false) on conflict (code) do nothing`,
    [code, b.name, b.market],
  );
  return true;
}

export async function getState(key: string) {
  const rows = await q<{ value: string }>(`select value from worker_state where key = $1`, [key]);
  return rows[0]?.value ?? null;
}

export async function setState(key: string, value: string) {
  await q(
    `insert into worker_state (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`,
    [key, value],
  );
}

/** Stocks the intraday scanner watches: D+W setups that pass your filter, plus both watchlists. */
export async function getCandidateCodes(s: Settings): Promise<string[]> {
  const e = eligibleSql(s);
  const rows = await q<{ code: string }>(
    `select s.code ${SETUP_JOINS} where ${e.sql}
     union
     select code from watchlist
     union
     select code from sniper_watchlist`,
    e.params,
  );
  return rows.map((r) => r.code);
}

/**
 * Why a stock may alert: 'setup' (filtered D+W setup), 'watch' (watchlist only), or null (it may not).
 * With `sniper`, only a filtered D+W setup that is also a sniper setup ('setup') or a stock on the
 * sniper watchlist ('snipe') may alert. The regular watchlist doesn't get sniper pings, and the
 * sniper watchlist doesn't get the other kinds.
 */
export async function alertSource(
  code: string,
  s: Settings,
  sniper = false,
): Promise<'setup' | 'watch' | 'snipe' | null> {
  const e = eligibleSql(s, 2);
  if (sniper) {
    const sn = sniperSql(s, 2 + e.params.length);
    const [r] = await q<{ ok: boolean; snipe: boolean }>(
      `select coalesce((select ${e.sql} and ${sn.sql} ${SETUP_JOINS} where s.code = $1), false) as ok,
              exists (select 1 from sniper_watchlist where code = $1) as snipe`,
      [code, ...e.params, ...sn.params],
    );
    if (r?.ok) return 'setup';
    if (r?.snipe) return 'snipe';
    return null;
  }
  const [r] = await q<{ setup: boolean; watch: boolean }>(
    `select coalesce((select ${e.sql} ${SETUP_JOINS} where s.code = $1), false) as setup,
            exists (select 1 from watchlist where code = $1) as watch`,
    [code, ...e.params],
  );
  if (r?.setup) return 'setup';
  if (r?.watch) return 'watch';
  return null;
}
