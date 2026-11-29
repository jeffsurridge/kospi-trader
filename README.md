# KOSPI Trader

A live scanner and dashboard for momentum trading on the Korean stock market (KOSPI and KOSDAQ). It watches every listed stock and finds the ones trending up on both the daily and weekly charts. During the session it pings you when one of those stocks pulls back to its 9 EMA on the 5- or 10-minute chart. Each alert comes with a position size, a stop and a take-profit already worked out.

It is a signal and journaling tool. It does not place orders.

## What it does

### 1. Finds D+W setups

After the close each day, it checks every scanned stock for **daily + weekly (D+W) confluence**:

- the last completed daily close is above the daily 9 EMA, **and**
- the last completed weekly close is above the weekly 9 EMA.

Stocks that newly qualify raise a **swing** alert. You can also require a 9 > 20 > 50 EMA stack on the daily chart. Liquidity, price, market-cap and fundamentals filters narrow the list further (see [Settings](#settings)).

### 2. Pings intraday entries

During market hours it runs a state machine every minute on the 5m and/or 10m chart, for D+W setups and your watchlist only:

| State | Moves on when | Alert |
|---|---|---|
| idle → armed | N closes in a row above the 9 EMA | **WATCH** |
| armed → triggered | a bar's low pulls back to within tol% of the 9 EMA | **ENTRY** |
| any → idle | a bar closes more than tol% below the 9 EMA (setup failed) | none |
| triggered → armed | N fresh bars holding clear above the EMA (allows a second pullback) | none |

Bars in the 15:20–15:30 closing auction update the state but never alert.

### 3. Sizes the trade

Each alert is sized with fixed-fractional risk:

- **Stop** = entry − `atrMult` × ATR, rounded down to a valid KRX tick
- **Shares** = (equity × risk %) ÷ stop distance, capped at what your equity can buy
- **Take-profit** = 3R above entry

### 4. Scores fundamentals

Once a day it scores liquid stocks against the 13-point checklist in [Fundamental-Analysis.md](Fundamental-Analysis.md). Data comes from Naver and OpenDART, and some metrics are adapted for Korea (details at the top of [lib/fundamentals.ts](lib/fundamentals.ts)). Each stock gets a **tier**:

- **Tier 1:** 11+ points
- **Tier 2:** 8–10 points
- **Tier 3:** fewer than 8 points

Stocks also get a market-cap label: Large (₩10T+), Mid (₩2T–10T), Small (₩300B–2T), and 💩 (under ₩300B, or a share price under ₩1,000).

### 5. Tracks positions

You log trades you take. The dashboard shows live P&L in KRW, %, and R multiples, and flags when price crosses your stop or target. The chart draws the stop-loss and take-profit zones, the EMAs and the 200 SMA.

## Architecture

```
            ┌──────────────┐   polls    ┌────────────────────┐
            │   worker/    │ ─────────► │ Naver Finance      │  prices, bars, universe, financials
            │  (tsx loop)  │ ─────────► │ OpenDART (optional)│  FCF, buybacks, English names
            └──────┬───────┘            └────────────────────┘
                   │ writes + NOTIFY
            ┌──────▼───────┐
            │  PostgreSQL  │  stocks, bars, setups, alerts, fundamentals, positions, settings
            └──────┬───────┘
                   │ LISTEN (server-sent events via /api/stream)
            ┌──────▼───────┐
            │ Next.js app  │  dashboard at http://localhost:3000
            └──────────────┘
```

- **[worker/index.ts](worker/index.ts):** background process with these loops:
  - quotes every 5s during market hours
  - intraday scan every minute
  - the full universe at 08:30 KST
  - the daily D+W scan at 15:40 KST
  - fundamentals at 16:00 KST

  It reacts instantly when you change your watchlist or settings in the dashboard.
- **[lib/](lib/):** the shared logic:
  - strategy rules ([strategy.ts](lib/strategy.ts))
  - indicators
  - sizing ([sizing.ts](lib/sizing.ts))
  - the eligibility filter ([eligibility.ts](lib/eligibility.ts))
  - data clients ([naver.ts](lib/naver.ts), [dart.ts](lib/dart.ts))
  - KST market-hours helpers
- **[app/](app/):** the Next.js dashboard and API routes for candidates, alerts, bars, positions, settings, watchlist, search and the order book.
- **[components/](components/):** dashboard UI, including the candidate table, alert feed (with sound), [lightweight-charts](https://github.com/tradingview/lightweight-charts) chart, stock panel, fundamentals card and position cards.
- **[db/schema.sql](db/schema.sql):** the database schema. The worker applies it on start.

### Data sources

- **Naver Finance:** prices, bars, the stock universe and financials. These are unofficial endpoints (the same JSON the Naver Finance site loads), so they need no key, but they can change or rate-limit without notice. The polling rates suit a single local install. Don't run it from a shared server or crank the intervals down.
- **OpenDART:** optional. Korea's official disclosure system, used for free cash flow, buybacks and English company names.

## Setup

Requirements: Node.js 20+ and a local PostgreSQL. It is designed to run on your own machine (see [Data sources](#data-sources)).

```bash
git clone https://github.com/jeffsurridge/kospi-trader.git
cd kospi-trader
npm install
cp .env.example .env      # set your Postgres password in DATABASE_URL
npm run db:setup          # creates the kospi_trader database and applies the schema
npm run dev               # starts the dashboard (port 3000) and the worker together
```

Optional: add a free [OpenDART](https://opendart.fss.or.kr/) key to `.env` as `OpenDart_API=...`. It enables the free-cash-flow and buyback metrics and official English company names. Without it, those metrics show as N/A.

| Script | What it does |
|---|---|
| `npm run dev` | Next.js dev server + worker in watch mode |
| `npm run build` / `npm start` | Production build, then run the web app and worker |
| `npm run worker` | Worker only |
| `npm run db:setup` | Create the database and apply the schema |
| `npm run typecheck` | TypeScript check |

Worker logs go to the terminal and to `logs/worker.log`.

## Settings

All settings are editable in the dashboard's settings modal. Defaults are in [lib/settings.ts](lib/settings.ts).

| Setting | Default | Meaning |
|---|---|---|
| Equity | ₩100,000,000 | Account size used for sizing |
| Risk % | 1% | Equity risked per trade |
| ATR mult / period | 2 × ATR(14) | Stop distance |
| Entry timeframes | 10m | 5m and/or 10m |
| Bars above EMA | 2 | Closes above the 9 EMA needed to arm |
| Pullback tolerance | 0.15% | How close to the 9 EMA counts as a touch; also the failure buffer |
| Min avg traded value | ₩3B | 20-day average daily value, as a liquidity filter |
| Min price | ₩1,000 | |
| Markets | KOSPI | KOSPI and/or KOSDAQ |
| Require EMA stack | off | Daily 9 > 20 > 50 |
| Max fundamentals tier | 3 (all) | Only setups at this tier or better can alert |
| Allowed cap labels | all | Filter by Large / Mid / Small / 💩 |

## License

[MIT](LICENSE)

## Disclaimer

Personal tool for research and trade management. It is not financial advice, and the data sources are unofficial and may be delayed or wrong.
