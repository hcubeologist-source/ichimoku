# Ichimoku Scanner — Plan

Decision-support swing desk for NSE/BSE equities on the Ichimoku Kinko Hyo system. Not advice; the owner confirms every trade. If nothing passes the gates the app says "No qualifying trade today" and gates are never loosened.

## 1. Architecture

```
apps/web      Vite + React 19 + TS strict, Tailwind 4, TanStack Router/Query, Zustand, lightweight-charts (lazy)
apps/worker   Cloudflare Worker (Hono): /api/*, cron handlers, serves apps/web/dist as static assets
packages/core Pure TS, zero runtime deps: indicators, ichimoku, tradeplan, backtester, allocation, charges
gateway/      Optional Node order gateway (static IP), built last, flagged off
```

- `core` is the single source of truth for every number. Web and worker import it; nothing is computed twice differently.
- Worker precomputes one compact **snapshot** per instrument after EOD backfill/top-up and stores it in D1. The browser fetches snapshots only; candle arrays go to the browser for the open chart only.
- Live overlay: browser opens one Upstox Market Data Feed V3 websocket (authorised URL issued by the Worker), a quote normaliser merges LTP/prev-close/volume onto snapshots on a controlled cadence (selected + watchlist 1 s, scanner ~10 s), batched with `requestAnimationFrame`.
- Demo mode: until Upstox credentials exist, the worker serves recorded sample candles from the repo (`apps/worker/demo/`). Every screen carries a "DEMO DATA" badge; no invented live prices.

## 2. Data model (D1, additive idempotent migrations)

| table | purpose | key / indexes |
|---|---|---|
| `instruments` | master (key, symbol, exchange, series, isin, name, lot, tick, sector) | pk `instrument_key`; idx `(exchange, series)`, `symbol` |
| `candles_d` | adjusted daily OHLCV | pk `(instrument_key, date)` |
| `corp_actions` | splits/bonus/dividend/results/board | idx `(instrument_key, ex_date)` |
| `snapshots` | latest scanner row (score, band, confirm, cloud, kijun%, atr%, rvol, liquidity, setup age, asof) | pk `instrument_key`; idx `(band, score)` |
| `snapshot_history` | dated snapshots for setup journey | pk `(instrument_key, date)` |
| `evidence` | nightly backtest stats per signal profile (n, hit5/6/7, median days, expectancy, MAE, OOS) | pk `(scope, profile_hash)` |
| `news` | normalised items + rule/AI class (cached by article id) | pk `id`; idx `(instrument_key, ts)` |
| `plans` / `paper_trades` / `journal` | trade plans, simulated fills, notes | idx `(status, created)` |
| `alerts`, `push_subs` | rules and web-push endpoints | |
| `order_audit` | every order attempt (idempotency key, request, outcome) | unique `idem_key` |
| `jobs` | cron/backfill progress and last success | pk `name` |

KV: config, hot quote cache, instrument-master version, rate-limit counters. Tokens: AES-GCM encrypted in D1 `auth` row (HttpOnly cookie holds only a session id); never logged.

## 3. Core engine (phase 2)

Indicators (SMA/EMA, RSI, MACD, Stoch, ADX/DI, ATR, Bollinger, Donchian, VWAP, OBV, CMF, MFI, ROC, CCI, RVOL, 52w, pivots) return arrays aligned to input length with `NaN` warm-up. Ichimoku gives displaced (chart) and same-session (signal) clouds, score table, band, 2-close confirmation, setup journey and dated cross events. Golden fixtures: `tools/fixtures/gen_fixtures.py` (pandas-ta) writes CSVs checked into `packages/core/test/fixtures`; tests assert within tolerance. Until the Python script is run, tests also include hand-computed unit cases so CI never depends on Python.

## 4. Phases

1. Repo, tooling, CI, deploy skeleton, Demo mode shell. *(done)*
2. `core` indicators + Ichimoku + tests. *(done; pandas-ta golden fixtures still open)*
3. Upstox: OAuth (state-validated), analytics token, instrument master, candles V3, quote normaliser, feed URL, priority queue. *(done except the browser-side websocket + protobuf decoder, see addendum)*
4. Pipeline (GitHub Actions) + snapshots + scanner + chart + stock page. *(done; pipeline untested against live Upstox)*
5. Backtester, regime, trade plan, evidence, allocation, Desk. *(done; sector not available in Upstox data)*
6. News (Upstox News API + Google fallback), events, alerts. *(done)*
7. Paper trading, journal, Lab, News page, indicators, best-odds ranking, live websocket. *(done)*
8. Gateway + live ordering. *(deferred: owner does not want order placing for now)*
9. Perf, a11y, security, screenshots at 375/1440.

Each phase: typecheck, lint, test, build, commit, short report.

## 5. Risks and mitigations

| risk | mitigation |
|---|---|
| Upstox candles unadjusted | verify against corp actions in phase 3; adjust in worker; document |
| Rate limits on ~4–5k-symbol backfill | resumable priority queue, `jobs` progress, explicit states |
| Worker CPU/subrequest limits | batch per cron invocation, chunked resumable backfill, D1 batches |
| D1 size/row limits | ~1y daily × ~5k ≈ 1.3M rows; fine; prune beyond retention |
| Orders need static IP (since 1 Apr 2026) | Worker can't; gateway on VPS (phase 8); Level 0 deep link/ticket ships on |
| Look-ahead bias in backtests | completed candles only, next-open entry, stop-first on same-candle ambiguity, tests |
| Small samples read as "probability" | <30 pooled trades = "insufficient evidence", BUY SETUP disabled |
| Stale price shown as live | freshness badge from normaliser; invalid token ⇒ never LIVE |
| Secrets leakage | secrets only in Cloudflare; CI secret scan; CSP; no token in logs |
| Bundle budget 200 KB gz | code-split chart/panels; budget check in CI |

## 6. Addendum: Cloudflare free plan (no card) and fast loading

**Constraint:** no payment method on Cloudflare. Everything must run on the Workers Free plan. Used: Workers, static assets, Cache API, cron triggers, D1 and KV (free tier, optional). **Not used:** Workers Paid, R2 (needs a card even for its free tier), Queues, paid Durable Objects, Browser Rendering. Workers AI (free daily allowance) stays optional.

Free-plan limits that shaped the design (from Cloudflare docs, verify in the dashboard): ~10 ms CPU per request, 50 subrequests per request, D1 100k row-writes/day and 5M row-reads/day, KV 1k writes/day.

**Upstox facts verified in the docs (Dec 2026), and what they imply**

| fact | consequence |
|---|---|
| Historical/quote APIs: 50/s, 500/min, **2,000 per 30 min** | A one-call-per-stock backfill of ~3,000 NSE equities takes ~45 min; too slow and too many subrequests for a Worker. |
| OHLC Quotes V3 takes **500 keys per call** (`interval=1d`) | Whole-universe live overlay and the daily top-up = ~6 calls. |
| Daily candle V3: up to a decade per call | One call per stock for 1 year of history. |
| **Analytics Token**: 1 year, read-only, no static IP, works for candles, quotes, news, fundamentals, websocket | The data path uses it and needs no daily login. Daily OAuth is only for portfolio/orders. |
| OAuth token expires **03:30 IST** daily | Expiry computed from that rule, banner shown, cached prices never marked live. |
| Feed authorise URL is **single-use** | Worker issues a fresh one on every connect/reconnect; never cached. |
| Quote responses are keyed `SEGMENT:SYMBOL` | Parser keys by `instrument_token` inside the entry. |
| Instrument master: public gz files (NSE ≈ 2.2 MB gz, 88k rows incl. derivatives) | Parsed only in Node (pipeline), never in a Worker. ~2.8k NSE `EQ` + `BE` stocks. |

**Heavy work runs in GitHub Actions (free), not in the Worker.** A scheduled workflow (after close, Mon-Fri) uses `@ichimoku/upstox` + `@ichimoku/core` with the Analytics Token as a GitHub secret to: download the master, backfill/top up candles (liquid names first so a usable snapshot exists early), compute snapshots, then POST them to the Worker's authenticated `/api/internal/ingest`. Candle history is cached between runs with `actions/cache`; a weekly full refresh repairs split/bonus adjustment drift. Row-writes stay ~5k/day (one snapshot shard per 500 instruments), far under D1's 100k.

**Why loading never hangs**
- Scanner = one precomputed, gzip-able snapshot read (a handful of D1 rows, edge-cached), not a computation.
- Every Worker route has a hard ceiling: 7 s upstream timeout, one retry, 4 s max queue wait, then an explicit error code (`token_invalid`, `rate_limited`, `upstream_timeout`, `no_credentials`).
- Browser `api()` aborts at 8 s; every block has an error state with Retry. No spinner outlives its deadline.
- Live overlay is one REST call for up to 500 symbols; websocket is an upgrade, REST is the fallback.
- Today's in-progress daily bar is flagged `partialLast` and excluded from confirmation.

**Adjustment policy:** Upstox ratio strings are ambiguous, so `adjustIfNeeded` only adjusts when the price gap across the ex-date matches a candidate factor, and reports skipped actions. Whether Upstox daily candles arrive pre-adjusted can only be confirmed with real data; the first pipeline run logs the verdict per action.

**Phase 3 websocket:** done. `core/feed.ts` decodes MarketDataFeed V3 (FeedResponse/Feed/LTPC/FullFeed/MarketInfo) without a protobuf library; subscriptions are binary UTF-8 JSON frames (mode `full` for OHLC + volume); verified against the real feed.
