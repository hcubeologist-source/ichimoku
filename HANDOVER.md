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
1. Skeleton, CI: done. 2. Core indicators + Ichimoku: done (**pandas-ta golden fixtures not done**). 3. Upstox integration: done except **browser websocket + protobuf**. 4. Pipeline, scanner, chart, stock page: done, **never run against real Upstox data**. 5. Backtester, charges, regime, Trade Plan engine, allocation, Desk/Plan/Settings UI and new design system: done and unit-tested; **not yet seen with real pipeline output and not visually reviewed at 375/1440px**. 6. News/events/alerts: done and unit-tested, **never run against the live feeds** (pipeline `intel.ts`: Google News RSS per stock + Upstox corporate-action ex-dates, only for stocks passing every other gate, max 60 per run, `--no-intel` disables). A failed feed is UNKNOWN, never PASS. No free source lists results/board-meeting dates, so the events gate stays UNKNOWN unless the user ticks Settings > Results dates (`effectiveVerdict` in core). Alerts are in-app only (Desk 'What changed'); no push on the free plan. NSE event-calendar scraping was deliberately not used (needs browser-spoofed cookies). 7-9: **not started**.

## Immediate next steps
1. Owner pushes latest commits; Pages redeploys.
2. Owner runs Actions > Daily snapshot. Verify the pipeline against real data. Things to confirm and fix from logs: does batch quote `live_ohlc` hold the final daily bar after close (top-up path), are Upstox candles already split-adjusted (log lines `SYMBOL: gaps ... applied= skipped=`), ingest returns ok, `/api/health` `snapshotAsOf` set.
3. Visually review the redesigned UI (Desk, Scanner, Stock, Settings) at 375 and 1440 px once a real snapshot exists. Check the Actions log line `intel lookups: N` and that plans show headlines. Then 7 portfolio/journal/paper trading, 8 gateway (flagged off), 9 perf/a11y/security. Also open: sector strength, Lab UI, pandas-ta fixtures, browser websocket.

## Known issues / decisions
- Demo mode has no sample data; no fake prices by design. Before a snapshot exists the scanner shows an empty state (503 `no_snapshot` is expected and logged by the browser).
- Cloud on the chart is two lines, not a filled band. Cloud future dates use weekdays (holidays unknown).
- Volume and Kijun-distance score points are direction-signed (mirror for bearish); RVOL excludes today.
- Pipeline skips stocks with one-day turnover below Rs 1 crore (Poor liquidity blocks entry anyway) to fit the first run into one rate window.
- Cloudflare Web Analytics beacon is allowed in CSP (`_headers`, worker `secureHeaders`).
- Auth: `/api/auth/status` exposes `redirectUri` and `clientIdHint` to debug Upstox `UDAPI100068`.
- Tooling quirk: Bash heredocs with apostrophes can fail in this harness; use the Write tool for files.

## Commands
`npm run check` (typecheck, lint, tests, build) then `node tools/check-bundle-size.mjs` (initial JS budget 200 KB gzip, currently about 122). Local Pages run: `npx wrangler pages dev apps/web/dist --port 8788 --d1 DB=<id>`.
