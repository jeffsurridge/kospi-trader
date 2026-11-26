// Korea Standard Time helpers (UTC+9, no daylight saving).
const KST_MS = 9 * 3600_000;

export const pad = (n: number) => String(n).padStart(2, '0');

export function kst(d: Date | number = new Date()) {
  const t = new Date((typeof d === 'number' ? d : d.getTime()) + KST_MS);
  return {
    y: t.getUTCFullYear(),
    m: t.getUTCMonth() + 1,
    d: t.getUTCDate(),
    dow: t.getUTCDay(),
    hh: t.getUTCHours(),
    mi: t.getUTCMinutes(),
  };
}

export const kstDate = (d: Date | number = new Date()) => {
  const p = kst(d);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
};

export const kstMinutes = (d: Date | number = new Date()) => {
  const p = kst(d);
  return p.hh * 60 + p.mi;
};

export const OPEN_MIN = 9 * 60; // 09:00
export const CLOSE_MIN = 15 * 60 + 30; // 15:30

export const isWeekday = (d: Date | number = new Date()) => {
  const w = kst(d).dow;
  return w >= 1 && w <= 5;
};

/** Regular session 09:00-15:30 KST on a weekday. */
export const isMarketHours = (d: Date | number = new Date()) =>
  isWeekday(d) && kstMinutes(d) >= OPEN_MIN && kstMinutes(d) <= CLOSE_MIN;

/** Session plus 15 min so the final 5m/10m bar (15:30 closing print) gets evaluated. */
export const isIntradayWindow = (d: Date | number = new Date()) =>
  isWeekday(d) && kstMinutes(d) >= OPEN_MIN && kstMinutes(d) <= CLOSE_MIN + 15;

export const isAfterClose = (d: Date | number = new Date()) => kstMinutes(d) >= CLOSE_MIN + 5;

/** 'YYYYMMDDHHmm' in KST, the format Naver's chart API takes. */
export function naverStamp(d: Date | number) {
  const p = kst(d);
  return `${p.y}${pad(p.m)}${pad(p.d)}${pad(p.hh)}${pad(p.mi)}`;
}

export const compact = (ymd: string) => ymd.replace(/-/g, '');

export function addDays(ymd: string, n: number) {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** 'YYYYMMDDHHmmss' (KST) -> epoch ms */
export function parseNaverDateTime(s: string) {
  return (
    Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12)) -
    KST_MS
  );
}

/** epoch ms -> seconds shifted so charts display KST wall-clock time. */
export const chartTime = (ms: number) => Math.floor((ms + KST_MS) / 1000);
