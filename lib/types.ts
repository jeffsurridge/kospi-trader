// Shapes the API returns to the browser.
export type AlertKind = 'swing' | 'watch' | 'entry' | 'sniper';

export type Alert = {
  id: number;
  created_at: string;
  code: string;
  name: string;
  market_cap: number | null;
  tier: number | null;
  score: number | null;
  /** 'setup' = D+W setup, 'watch' = watchlist only, 'snipe' = sniper watchlist only */
  source: 'setup' | 'watch' | 'snipe' | null;
  kind: AlertKind;
  tf: string;
  bar_time: string;
  price: number;
  ema9: number | null;
  atr: number | null;
  stop: number | null;
  shares: number | null;
  risk_krw: number | null;
  message: string;
  read: boolean;
};

export type IntradayState = 'idle' | 'armed' | 'triggered';

export type IntradayInfo = {
  state: IntradayState;
  ema9: number | null;
  atr: number | null;
  close: number | null;
  barEnd: number | null;
};

export type Candidate = {
  code: string;
  name: string;
  market: string | null;
  market_cap: number | null;
  tier: number | null;
  score: number | null;
  watch: boolean;
  /** on the sniper watchlist */
  snipe: boolean;
  /** passes the D+W filter (tier + cap) -> can alert */
  eligible: boolean;
  /** liquid D+W confluence before the tier/cap filter */
  base: boolean;
  as_of: string | null;
  close: number | null;
  avg_value: number | null;
  d_ema9: number | null;
  d_ema20: number | null;
  d_ema50: number | null;
  d_atr: number | null;
  w_close: number | null;
  w_ema9: number | null;
  w_ema50: number | null;
  /** completed weekly closes in a row above the weekly 9 EMA */
  w_above: number | null;
  /** sniper setup: passes the D+W filter and the sniper rules */
  sniper: boolean;
  /** daily close above the daily 9 EMA, in daily ATRs */
  d_ext: number | null;
  /** price above the weekly 9 EMA, in weekly ATRs */
  w_ext: number | null;
  daily_ok: boolean | null;
  weekly_ok: boolean | null;
  d_stack: boolean | null;
  w_stack: boolean | null;
  confluence: boolean | null;
  intraday: Record<string, IntradayInfo>;
  price: number | null;
  change_pct: number | null;
  volume: number | null;
  value: number | null;
};

export type Quote = {
  code: string;
  price: number;
  prev_close: number;
  change_pct: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  value: number;
  status: string;
  updated_at: string;
};

export type DailyEval = {
  asOf: string;
  close: number;
  avgValue: number;
  dEma9: number | null;
  dEma20: number | null;
  dEma50: number | null;
  dAtr: number | null;
  wAsOf: string | null;
  wClose: number | null;
  wEma9: number | null;
  wEma20: number | null;
  wEma50: number | null;
  wAtr: number | null;
  wAbove: number;
  dEma9Prev: number | null;
  dailyOk: boolean;
  weeklyOk: boolean;
  dStack: boolean;
  wStack: boolean;
  confluence: boolean;
};

export type StockDetail = {
  code: string;
  name: string | null;
  name_en: string | null;
  market: string | null;
  market_cap: number | null;
  watch: boolean;
  intraday: Record<string, IntradayInfo>;
  price: number | null;
  change_pct: number | null;
  daily: DailyEval | null;
  range?: PriceRange;
};

/** A price and the day (or month, YYYY-MM, for the all-time high) it was set. */
export type PricePoint = { price: number; date: string };
export type PriceRange = { high52: PricePoint | null; low52: PricePoint | null; ath: PricePoint | null };

export type Tf = '1' | '5' | '10' | '60' | '240' | 'D' | 'W';

export type FundMetric = {
  id: number;
  group: string;
  label: string;
  value: string;
  verdict: string;
  pass: boolean;
  na?: boolean;
  /** shown for context, not counted in the score */
  context?: boolean;
};

export type Fundamentals = {
  code: string;
  score: number | null;
  tier: number | null;
  /** a different tier scored today; it applies if it's scored again on a later day */
  pending_tier: number | null;
  metrics: FundMetric[];
  biggest_risk: string | null;
  summary: string | null;
  updated_at: string;
  per: number | null;
  pbr: number | null;
  dividend_yield: number | null;
  sector: string | null;
};

export type Position = {
  id: number;
  code: string;
  opened_at: string;
  entry: number;
  shares: number;
  stop: number | null;
  /** stop when opened: defines 1R even after the stop is trailed */
  initial_stop: number | null;
  target: number | null;
  note: string | null;
  closed_at: string | null;
  exit_price: number | null;
  name: string;
  market_cap: number | null;
  tier: number | null;
  score: number | null;
  /** last stored quote */
  price: number | null;
  change_pct: number | null;
};
