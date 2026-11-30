-- Kospi Trader schema. Safe to run repeatedly.

create table if not exists stocks (
  code        text primary key,
  name        text not null,
  market      text not null,
  active      boolean not null default true,
  updated_at  timestamptz not null default now()
);

-- listed = currently listed on KRX (shown in "All stocks"); active = scanned for setups.
alter table stocks add column if not exists listed boolean not null default true;
alter table stocks add column if not exists market_cap float8;
alter table stocks add column if not exists name_en text;
alter table stocks add column if not exists industry_code integer;
alter table stocks add column if not exists corp_code text;

create table if not exists industries (
  no   integer primary key,
  name text not null
);

-- Fundamental quality score (your 13-metric checklist, Korean version).
create table if not exists fundamentals (
  code         text primary key,
  score        integer,
  tier         integer,              -- 1 / 2 / 3
  metrics      jsonb not null default '[]'::jsonb,
  biggest_risk text,
  summary      text,                 -- Naver company summary (Korean)
  raw          jsonb not null default '{}'::jsonb,
  dart         jsonb,                -- cached OpenDART results (FCF, buybacks)
  dart_at      timestamptz,
  updated_at   timestamptz not null default now()
);

-- Tier changes wait for a second day (see settleTier in lib/fundStore.ts).
alter table fundamentals add column if not exists pending_tier integer;
alter table fundamentals add column if not exists pending_since date;
alter table fundamentals add column if not exists score_version integer;

-- Daily snapshot of the consensus EPS, to see whether analysts revise up or down.
create table if not exists consensus_history (
  code text not null,
  d    date not null,
  eps  float8,
  primary key (code, d)
);

-- 3-month sector returns vs KOSPI, recomputed with each fundamentals run.
create table if not exists sector_stats (
  industry_code integer primary key,
  ret63         float8,
  members       integer,
  market_ret63  float8,
  updated_at    timestamptz not null default now()
);

create table if not exists daily_bars (
  code text not null,
  d    date not null,
  o float8, h float8, l float8, c float8, v float8,
  primary key (code, d)
);

-- 1-minute bars; 5m / 10m are built from these.
create table if not exists minute_bars (
  code text not null,
  ts   timestamptz not null,
  o float8, h float8, l float8, c float8, v float8,
  primary key (code, ts)
);

-- Latest daily/weekly evaluation per stock, plus intraday state per entry timeframe.
create table if not exists setups (
  code       text primary key,
  as_of      date,
  close      float8,
  avg_value  float8,
  d_ema9 float8, d_ema20 float8, d_ema50 float8, d_atr float8,
  w_as_of date,
  w_close float8, w_ema9 float8, w_ema20 float8, w_ema50 float8,
  daily_ok   boolean,
  weekly_ok  boolean,
  d_stack    boolean,
  w_stack    boolean,
  confluence boolean,
  intraday   jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Sniper inputs (see sniperSql in lib/eligibility.ts).
alter table setups add column if not exists w_atr float8;
alter table setups add column if not exists w_above integer;
alter table setups add column if not exists d_ema9_prev float8;

create table if not exists watchlist (
  code     text primary key,
  added_at timestamptz not null default now()
);

-- Hand-picked sniper candidates: scanned on 5m/10m and get SNIPER pings even without the D+W rules.
create table if not exists sniper_watchlist (
  code     text primary key,
  added_at timestamptz not null default now()
);

-- Your chart drawings, per stock. points = [{t: unix seconds, p: price}], shown on every timeframe.
create table if not exists chart_drawings (
  id         bigserial primary key,
  code       text not null,
  kind       text not null,          -- hline | trend | rect
  points     jsonb not null,
  color      text not null,
  created_at timestamptz not null default now()
);
create index if not exists chart_drawings_code_idx on chart_drawings (code);

create table if not exists quotes (
  code       text primary key,
  price      float8,
  prev_close float8,
  change_pct float8,
  open float8, high float8, low float8,
  volume     float8,
  value      float8,
  status     text,
  updated_at timestamptz not null default now()
);

create table if not exists alerts (
  id         bigserial primary key,
  created_at timestamptz not null default now(),
  code       text not null,
  kind       text not null,          -- swing | watch | entry
  tf         text not null,          -- D | 5 | 10
  bar_time   timestamptz not null,
  price      float8,
  ema9       float8,
  atr        float8,
  stop       float8,
  shares     integer,
  risk_krw   float8,
  message    text,
  read       boolean not null default false,
  unique (code, kind, tf, bar_time)
);
create index if not exists alerts_created_idx on alerts (created_at desc);
alter table alerts add column if not exists source text;   -- setup | watch

create table if not exists settings (
  key   text primary key,
  value jsonb not null
);

create table if not exists worker_state (
  key   text primary key,
  value text
);

-- Positions you've opened (logged by hand). Drawn on the chart as entry / stop / target zones.
create table if not exists positions (
  id         bigserial primary key,
  code       text not null,
  opened_at  timestamptz not null default now(),
  entry      float8 not null,
  shares     integer not null,
  stop       float8,
  target     float8,
  note       text,
  closed_at  timestamptz,
  exit_price float8
);
create index if not exists positions_open_idx on positions (code) where closed_at is null;
-- Stop when the trade was opened: 1R stays fixed even after you trail the stop.
alter table positions add column if not exists initial_stop float8;
