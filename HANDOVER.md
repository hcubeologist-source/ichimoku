# Handover: Ichimoku Scanner

Read this first in a new session. Last updated: 2026-12-07.

## What this is
Swing-trading decision-support desk for NSE/BSE equities on Ichimoku. Honest by design: no invented prices, no guaranteed returns, "No qualifying trade today" when nothing passes gates. The owner confirms every trade. Original brief: 14 sections (stack, Upstox, core engine, Trade Plan, scanner, news, trading, screens, perf, security, build order, acceptance). Phases are in `docs/PLAN.md`.

## Live setup
- Site: **https://ichimoku.hcubist.com** (Cloudflare **Pages** project `ichimoku-bl3`, free plan, no card).
- Repo: `github.com/hcubeologist-source/ichimoku`, branch `main`. **Claude's local git credential is a different GitHub account (403 on push); the owner pushes from their own terminal.** Always tell the owner to `git push origin main`.
- Pages build: command `npm run build`, output `apps/web/dist`, root `/`. The build also bundles the API to `apps/web/dist/_worker.js` (`tools/build-pages-worker.mjs`) and `_routes.json` sends only `/api/*` to it.
- D1 database `ichimoku` (id in `wrangler.jsonc`, binding `DB`). Table `blobs` self-creates on first ingest.
- Do NOT use Workers Paid, R2, Queues (need a card). Free plan limits drove the architecture (see PLAN.md section 6).

### Secrets
Cloudflare Pages (Production, type Secret): `UPSTOX_ANALYTICS_TOKEN`, `INGEST_SECRET`, `TOKEN_ENCRYPTION_KEY`, `UPSTOX_API_KEY`, `UPSTOX_API_SECRET`. GitHub Actions: `UPSTOX_ANALYTICS_TOKEN`, `INGEST_SECRET` (same value), `INGEST_URL` = `https://ichimoku.hcubist.com`. Full steps and Upstox app values: `SETUP.md`. Upstox redirect URL: `https://ichimoku.hcubist.com/api/auth/callback`.

## Architecture (monorepo, npm workspaces)
| path | role |
|---|---|
| `packages/core` | pure TS, no runtime deps: indicators, Ichimoku (score, bands, 2-close confirmation, journey, cross events), quote normaliser + freshness, priority RequestQueue (50/s, 500/min, 2000/30min), split/bonus adjuster, universe builder, snapshot row + liquidity + relevance ranking, IST/partial-bar helpers |
| `packages/upstox` | REST client (candles V3, OHLC V3 500 keys/call, market status, holidays, feed authorize, corporate actions), parsers, instrument master download, token expiry (03:30 IST) |
| `packages/pipeline` | daily job run in GitHub Actions: universe, liquidity-first backfill, top-up, snapshots, publish to `/api/internal/ingest`. CLI: `npm run run -w packages/pipeline -- [--full] [--limit N] [--dry] [--bse] [--min-turnover Cr]` |
| `apps/worker` | Hono API: `/api/auth/*` (OAuth, AES-GCM sealed cookie, CSRF), `/api/market/*` (status, quotes, candles, feed-url), `/api/scanner/snapshot`, `/api/internal/ingest`, `/api/health` |
| `apps/web` | Vite + React 19 + Tailwind 4 + TanStack Router/Query + Zustand. Scanner (virtualised, cards under 640px), Stock page (lazy lightweight-charts Ichimoku chart), Settings (Upstox connection) |
| `.github/workflows` | `ci.yml` (typecheck, lint, test, build, bundle budget, audit, gitleaks), `pipeline.yml` (Daily snapshot 17:00 IST Mon-Fri, manual run, Sunday full) |

Key verified Upstox facts: Analytics Token is read-only, 1 year, no static IP, enough for all market data; OAuth token expires 03:30 IST daily; feed authorize URL is single-use; quote responses are keyed `SEGMENT:SYMBOL` (use `instrument_token`); history limit 2,000 requests per 30 min.

## Status by phase
1. Skeleton, CI: done. 2. Core indicators + Ichimoku: done (**pandas-ta golden fixtures not done**). 3. Upstox integration: done, incl. the browser websocket (`apps/web/src/live.ts`, hand-rolled protobuf decoder `packages/core/src/feed.ts`, **verified against the real Upstox V3 feed on 2026-12-07**: market_info + snapshot decode correctly). 4. Pipeline, scanner, chart, stock page: done; a partial live snapshot exists (1,889 rows, no plans yet). 5. Backtester, regime, Trade Plan, allocation, Desk: done. 6. News/events/alerts: done. **News now comes from the Upstox News API** (`GET /v2/news`, 30 keys/call, last 7 days; launched Apr 2026): pipeline reads every plan candidate + the 60 most traded stocks in batches (`fetchUpstoxNews`), Google News RSS stays as a per-stock fallback/union for stocks passing every other gate; payload carries a `news` feed; worker `/api/market/news?keys=` (<=30, 10-min edge cache) serves live news. **News page is market-wide** (2026-12-07): one personal batch (watchlist + paper + setups) plus the 60 most traded and 60 strongest bullish stocks in 30-key batches (~116 stocks, 4 calls, shared edge cache). Every item gets expected impact (Bullish/Bearish/Neutral, mild/moderate/strong) and relevance (high/medium/low, 0-100) from the transparent keyword model `core/newsimpact.ts` (cues shown on each item; a reading guide, not a prediction), plus a per-stock news pulse. Day change: `core/quote.ts withPrevClose` fills a missing feed prev close from the snapshot (new session only on a weekday after 09:15 IST); `<Change>` in `components.tsx` shows amount + percent on Scanner, Stock, Desk watchlist/indices and Paper cards. 7. Paper trading (no live orders, by owner's decision): done. `core/paper.ts` (same rules as the backtest: trigger fill, ceiling cancel, 3-session expiry, stop-first, half at T1 then stop to cost, T2, time stop, slippage + charges), Paper page (`Portfolio.tsx`: live MTM, auto-evaluation against daily candles, journal notes, CSV export, JSON backup/restore; stored in localStorage only). Lab page (`Lab.tsx`): browser backtests over a basket with adjustable rules and a standard-vs-same-day cloud comparison. News page. Stock page: latest-signal table with Strong/Neutral/Weak strength, supporting indicators (`core/signals.ts`), live news. Desk: "Best odds" (`core/edge.ts`: stock hit-rate shrunk toward pooled, K=20). Scanner: Fresh / Volume surge / Near Kijun filters. 8. Gateway / live ordering: **not wanted for now** (owner, 2026-12-07). 9. Perf/a11y/security pass: partly (375/1440 spot-checked on Desk, Stock, Lab, Paper).

**Cloud definition changed (2026-12-07):** price-vs-cloud now uses the standard displaced cloud (`IchimokuConfig.cloudMode = 'displaced'`, spans from 26 bars ago, as drawn on the chart and on ichimokutrader.com). Previously the same-session cloud was used, which made old trends look like fresh 2-session setups (DRREDDY: "started 3 Dec" vs Kumo breakout 26 Oct). Span colour still uses today's spans (future cloud). Tenkan/Kijun cross still requires strictly above (other sites count a tie). **Lab finding on the 25 most traded stocks, ~4 years:** the raw signal has slightly negative net expectancy under both definitions (standard -0.20%/trade, same-day -0.13%; with a 3.5% stop cap -0.29% vs -0.19%). Differences are within noise; the evidence gate will keep most plans at WATCH until filters with real edge are found. Re-check on the full universe after a complete pipeline run.

## Immediate next steps
1. Owner pushes latest commits; Pages redeploys.
2. Owner runs Actions > Daily snapshot. Verify the pipeline against real data. Things to confirm and fix from logs: does batch quote `live_ohlc` hold the final daily bar after close (top-up path), are Upstox candles already split-adjusted (log lines `SYMBOL: gaps ... applied= skipped=`), ingest returns ok, `/api/health` `snapshotAsOf` set.
3. Deploy so `/api/market/news` exists (the live site 404s it until then), then check the Actions log lines `upstox news: N/M stocks read` and `intel lookups: N`. If Upstox rejects the Analytics Token for /v2/news, the pipeline falls back to Google News per stock and the UI says "live news unavailable".
4. Visually review the redesigned UI (Desk, Scanner, Stock, Settings) at 375 and 1440 px once a real snapshot exists. Check the Actions log line `intel lookups: N` and that plans show headlines. Then 7 portfolio/journal/paper trading, 8 gateway (flagged off), 9 perf/a11y/security. Also open: sector strength, Lab UI, pandas-ta fixtures, browser websocket.

## Known issues / decisions
- Demo mode has no sample data; no fake prices by design. Before a snapshot exists the scanner shows an empty state (503 `no_snapshot` is expected and logged by the browser).
- Cloud on the chart is two lines, not a filled band. Cloud future dates use weekdays (holidays unknown).
- Volume and Kijun-distance score points are direction-signed (mirror for bearish); RVOL excludes today.
- Pipeline skips stocks with one-day turnover below Rs 1 crore (Poor liquidity blocks entry anyway) to fit the first run into one rate window.
- Cloudflare Web Analytics beacon is allowed in CSP (`_headers`, worker `secureHeaders`).
- Auth: `/api/auth/status` exposes `redirectUri` and `clientIdHint` to debug Upstox `UDAPI100068`.
- Tooling quirk: Bash heredocs with apostrophes can fail in this harness; use the Write tool for files.

## Dev preview against the live API
`.claude/launch.json` config `web-live-api` runs Vite with `API_PROXY=https://ichimoku.hcubist.com` (vite.config reads `API_PROXY`), so the local UI shows real snapshot/candles/quotes without local secrets.

## Commands
`npm run check` (typecheck, lint, tests, build) then `node tools/check-bundle-size.mjs` (initial JS budget 200 KB gzip, currently about 122). Local Pages run: `npx wrangler pages dev apps/web/dist --port 8788 --d1 DB=<id>`.
