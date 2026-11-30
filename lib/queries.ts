export const ALERT_SELECT = `
  select a.*, coalesce(s.name, a.code) as name, s.market_cap, f.tier, f.score
  from alerts a left join stocks s on s.code = a.code
  left join fundamentals f on f.code = a.code`;

export const isCode = (c: unknown): c is string => typeof c === 'string' && /^[0-9A-Z]{6}$/.test(c);

/** The two market indices; their bars live in the same tables under these codes. */
export const INDEX_CODES = ['KOSPI', 'KOSDAQ'] as const;
export const isIndex = (c: unknown): c is 'KOSPI' | 'KOSDAQ' => c === 'KOSPI' || c === 'KOSDAQ';
/** A stock code or an index (anything that has a chart). */
export const isChartCode = (c: unknown): c is string => isCode(c) || isIndex(c);
