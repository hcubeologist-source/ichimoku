# Handover: Ichimoku Scanner

Read this first in a new session. Last updated: 2026-12-10 (evening).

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
1. Skeleton, CI: done. 2. Core indicators + Ichimoku: done (**pandas-ta golden fixtures not done**). 3. Upstox integration: done, incl. the browser websocket (`apps/web/src/live.ts`, hand-rolled protobuf decoder `packages/core/src/feed.ts`, **verified against the real Upstox V3 feed on 2026-12-07**: market_info + snapshot decode correctly). 4. Pipeline, scanner, chart, stock page: done; a partial live snapshot exists (1,889 rows, no plans yet). 5. Backtester, regime, Trade Plan, allocation, Desk: done. 6. News/events/alerts: done. **News now comes from the Upstox News API** (`GET /v2/news`, 30 keys/call, last 7 days; launched Apr 2026): pipeline reads every plan candidate + the 60 most traded stocks in batches (`fetchUpstoxNews`), Google News RSS stays as a per-stock fallback/union for stocks passing every other gate; payload carries a `news` feed; worker `/api/market/news?keys=` (<=30, 10-min edge cache) serves live news. **News page is market-wide** (2026-12-07): one personal batch (watchlist + paper + setups) plus the 60 most traded and 60 strongest bullish stocks in 30-key batches (~116 stocks, 4 calls, shared edge cache). Every item gets expected impact (Bullish/Bearish/Neutral, mild/moderate/strong) and relevance (high/medium/low, 0-100) from the transparent keyword model `core/newsimpact.ts` (cues shown on each item; a reading guide, not a prediction), plus a per-stock news pulse. Day change: `core/quote.ts withPrevClose` fills a missing feed prev close from the snapshot (new session only on a weekday after 09:15 IST); `<Change>` in `components.tsx` shows amount + percent on Scanner, Stock, Desk watchlist/indices and Paper cards. 7. Paper trading (no live orders, by owner's decision): done. `core/paper.ts` (same rules as the backtest: trigger fill, ceiling cancel, 3-session expiry, stop-first, half at T1 then stop to cost, T2, time stop, slippage + charges), The localStorage Paper page and Lab were removed on 2026-12-10; paper trades now live in Supabase (see Accounts section). News page. Stock page: latest-signal table with Strong/Neutral/Weak strength, supporting indicators (`core/signals.ts`), live news. Desk: "Best odds" (`core/edge.ts`: stock hit-rate shrunk toward pooled, K=20). Scanner: Fresh / Volume surge / Near Kijun filters. 8. Gateway / live ordering: **not wanted for now** (owner, 2026-12-07). 9. Perf/a11y/security pass: partly (375/1440 spot-checked on Desk, Stock, Lab, Paper).

**Cloud definition changed (2026-12-07):** price-vs-cloud now uses the standard displaced cloud (`IchimokuConfig.cloudMode = 'displaced'`, spans from 26 bars ago, as drawn on the chart and on ichimokutrader.com). Previously the same-session cloud was used, which made old trends look like fresh 2-session setups (DRREDDY: "started 3 Dec" vs Kumo breakout 26 Oct). Span colour still uses today's spans (future cloud). Tenkan/Kijun cross still requires strictly above (other sites count a tie). **Lab finding on the 25 most traded stocks, ~4 years:** the raw signal has slightly negative net expectancy under both definitions (standard -0.20%/trade, same-day -0.13%; with a 3.5% stop cap -0.29% vs -0.19%). Differences are within noise; the evidence gate will keep most plans at WATCH until filters with real edge are found. Re-check on the full universe after a complete pipeline run.

## Desk redesign, alerts, sync, rate limits (2026-12-09)
- **Desk** (`Desk.tsx`): index strip, regime + breadth cards, **Market movers** board (tabs: Momentum now, Top since signal, Fresh signals, Strong bullish) over the top 120 bullish non-poor-liquidity names with live price, day %, **% since signal** (start price = close / (1 + moveSince)), projected volume multiple (front-loaded curve `t^0.7`, `board.ts sessionFraction`), score bar. Watchlist panel shows day % and **% since added**. "Closest to a buy" replaces the old Best odds + On watch cards. Scanner's "Nd old" column is now "Since signal" (+ sort).
- **Live board** `board.ts useBoard()`: one shared quotes query (watchlist + candidates, max 150 keys) used by the Desk and the alert engine. Starred stocks missing from the snapshot still show (stub row from `watchMeta`).
- **Alerts** (`alerts.ts` pure rules + store, `Notifications.tsx` engine/bell/toasts): watchlist day move levels (3/5/8%), gain since starred (+5/+10/+20/-5%), momentum breakouts (bullish band, day >= 3%, projected volume >= 1.5x, max 5 per check), buy-setup changes, high-risk news on starred stocks. Deduped by id. System notifications via the Notification API (service-worker fallback); only while a tab is open. Prefs in Settings.
- **Watchlist sync** (`apps/worker/src/sync.ts`, `apps/web/src/sync.ts`): random sync code in localStorage; `GET/PUT /api/sync/:code` stores `{watchlist, watchMeta, alertPrefs, updatedAt}` in D1 `blobs` under `u:<sha256(code)>`; last writer wins; CSRF header + 48 KB cap. Visiting `<project>.pages.dev` pushes state and redirects to `VITE_CANONICAL_HOST` (default `ichimoku.hcubist.com`) with `#sync=<code>`. Settings shows the code / copy link / use code.
- **Bug fixed:** worker `cached()` keyed index prev-close fills by the quotes URL, so every index got India VIX's close (+179,000% tiles). Now keyed per index and day. Client also prefers the websocket's prev close and blanks any index change above 40%.
- **Rate limits:** Upstox returns 429 with Retry-After, which penalises the whole isolate. Now: `/status` cached 60 s (client polls 60 s), `/quotes` edge-cached 5 s per key set (shared across tabs/devices), REST every 60 s while the websocket streams, and every route serves a "last good" copy (`stale: true`) instead of 429 when Upstox refuses.

## Push alerts with the browser closed (2026-12-09)
- Rules live in `packages/core/src/alerts.ts` (moved from the web app; web `alerts.ts`/`board.ts`/`store.ts` re-export them). Alert id = dedupe key = notification tag, so in-tab and push notifications for one event collapse into one.
- Crypto: `packages/core/src/webpush.ts` (separate entry `@ichimoku/core/webpush`, not in the core index: the Worker's WebCrypto typings reject it and the Worker never sends). RFC 8291 aes128gcm + RFC 8292 VAPID ES256, WebCrypto only. Tested by decrypting as the subscriber and verifying the JWT.
- Worker `apps/worker/src/push.ts`: `GET /api/push/key` (env `VAPID_PUBLIC_KEY`), `GET/PUT/DELETE /api/push/:syncCode` (CSRF) storing `p:<sha256(code)>` = {subscription, fired, verdicts, verdictDate}; cap 200 subscribers. Internal (INGEST_SECRET): `GET /api/internal/push/subscribers` (pairs each with `u:<same hash>` synced state), `POST /api/internal/push/report` (fired ids, verdicts, dead subscriptions).
- Job `packages/pipeline/src/alerts.ts` + `alerts-cli.ts` (`npm run alerts -w packages/pipeline [-- --setups-only]`): market status check (no price alerts unless NORMAL_OPEN), one OHLC call per 500 keys, max 5 notifications per person per run plus a summary, deletes 404/410 subscriptions. Workflow `.github/workflows/push-alerts.yml` (every 10 min, 09:15-15:20 IST) and a `--setups-only` step at the end of the Daily snapshot. No-op without the VAPID secrets.
- Browser: `apps/web/public/push-sw.js` imported into the Workbox SW (`importScripts`), `apps/web/src/push.ts` subscribe/unsubscribe, Settings row "Alerts when the browser is closed", Desk banner turns on both. Only on the deployed build (no SW in `vite dev`); the in-app browser pane has no push service, so the "on" path is verified by tests, not in the pane. Setup: SETUP.md section 5.

## Simplified metrics + MCP (2026-12-10)
- **Live score bug fixed:** the intraday volume point compared partial-day volume with a full-day average, so almost every 7 read as 5-6 in the morning and the Desk "7 & 6.5" board was empty. `toBoardRow` now projects volume to a full day (`sessionFraction`).
- **Six metrics everywhere** (`core/metrics.ts`): Score, Upside (exp.g, by session exp.d), Risk (plan-style stop, floored at max(1%, ATR)), Reward (upside/risk), Win (exp.p), Today. "Best setups" = confirmed, 6+, not poor, 0-6% above Kijun, ordered by whole score then reward x win (`bestSetupOrder`).
- Desk board: 3 views (Best setups, Fresh signals, Moving now), no score chips, no Avg/trade or Vol columns; "Closest to a buy" table removed. Scanner: 4 chips (Best setups on by default, Fresh, Pullback, Watchlist), sort Best/Reward/Upside/Win/Score/Since/Most traded; old saved filters are cleaned on load. Scanner metrics use the last close (the list is sorted on them).
- **MCP server** (`packages/mcp`, no deps, hand-rolled JSON-RPC): tools market_overview, find_setups, analyze_stock, compare_stocks, search_stocks, market_news; prompt discuss_opportunities. Remote: `POST /api/mcp` on the Worker (stateless Streamable HTTP, CORS *, parsed snapshot cached per isolate). Local: `npm run build:mcp` then `node packages/mcp/dist/ichimoku-mcp.mjs`. Setup for Claude/ChatGPT/Cursor: `docs/MCP.md`. **Watch after deploy:** first MCP call per isolate parses the ~1 MB snapshot; if the free plan's CPU limit trips (error 1102), cache a slimmer MCP view at ingest.

## MCP v2: one computation for web and MCP (2026-12-10)

- **today_pct bug:** Upstox REST quotes come with `prevClose: null`. The MCP then fell back to the snapshot row's own change (yesterday's move: INFY +1.94% while it was -1.97%). The web app filled prev close via `withPrevClose`; the MCP did not. Now both go through `priceView` (core `stockview.ts`).
- **6.5 score:** the score is a weighted sum with a half point for moderate volume, and the MCP showed the live sum while the app showed the close score. All surfaces now show `displayScore` (whole points); the raw sum is `score_points`. The Scanner shows the live score with the close score under it.
- **One RVOL:** `rvolOf` (today projected with `sessionFraction`, else last session). `liveScore` takes it as an argument.
- New core: `stockview.ts` (priceView, rvolOf, displayScore, scoreBreakdown, marketStatusOf), `deep.ts` (ichimokuDetail, dailyBasics, levelsOf, signalHistory, targetBeforeStop, suggestedStops), `metrics.stopOf`. Worker route `GET /api/market/events/:key` (Upstox corporate actions, 6 h cache).
- MCP: `analyze_stock` works for any symbol (fetches 1200 days of candles and builds the plan when the snapshot has none); new `check_position`. Schema in `README.md`. Tests: `packages/mcp/test/consistency.test.ts`.
- **Watch after deploy:** `analyze_stock`/`check_position` do about 30 ms of candle work per call (Node measurement), on top of the snapshot parse. If the Worker hits the free-plan CPU limit (error 1102 / "exceeded CPU"), move the deep analysis to the local stdio server or cache per key.

## F&O tab (2026-12-10)

- Pipeline: `foContracts` reads NSE_FO futures/options from the instrument master it already downloads: row `fo` = near/next lot and expiry, strike step near the money (odd strikes of adjusted series ignored). F&O rows also get `lv` (live score both ways) and, when bearish, `expS` from `shortTrades` (long rules on the mirrored series).
- Core `fno.ts`: `foSetup` (side, stop, R:R, win, per-lot rupees, contract month, ATM strike), `shortStopOf`. Web `/fno` (Long / Short, filters, search). MCP `fno_setups` + `fno` block in `analyze_stock`.
- **Needs the next daily pipeline run**: until then the snapshot has no `fo` and the tab says so.
- Not shown: margin (exchange/broker) and option premiums (option quotes are not fetched).

## Version 2 (2026-12-10): early momentum, sortable tables, F&O plays, one quote feed

- **Shared live quotes** (`GET /api/market/quotes/all`, worker `allQuotes`): every scan key + 6 indices, about 3 Upstox OHLC calls, edge-cached 10 s, in-isolate memory and in-flight sharing, stale copy on refusal. Keys come from the D1 blob `keys` (written at ingest), else are read from the snapshot once. Web `useAllQuotes` / `useQuoteMap` / `useLiveQuotes` read it (direct `/quotes?keys=` only for keys outside the scan, or when the feed fails); MCP (worker and stdio) too. This replaced per-page/per-scroll key sets, the cause of repeated rate-limit hits.
- **Stages and early momentum** (`core/momentum.ts`): `stageOf` (STARTING / FRESH / PULLBACK / TRENDING / BUILDING / EXTENDED / NONE, mirrored for bearish), `momentumStart` (live: cloud breakout or score +2 to 4+, RVOL >= 1.3, day move 0.5-6%, within 6% of Kijun), `liveStage`, `sizeTiers` (Large = top 100 NSE by traded value, Mid next 150, rest Small; ETFs excluded via `isFund`). Momentum alerts (in-tab and push) now use `momentumStart` across every liquid stock instead of "day >= 3% on 1.5x volume" in a top-120 list.
- **Snapshot rows** gain `hist` (close scores of the previous 5 sessions) and `lv` for every row (was bullish only). Both need the next pipeline run; until then the 5d column is "—" and live stage works only on rows that already have `lv`.
- **Relevance v2**: confirmation 15, size & liquidity up to 15 (by traded value), +5 when the score rose 3+ in 5 sessions; computed live in the browser and MCP.
- **Glossary** (`core/glossary.ts`): one definition per metric (what / how / use), shown by the ⓘ buttons (`apps/web/src/table.tsx` `Info`) and returned by MCP `explain_metrics`.
- **Tables** (`table.tsx`): `useSort` (click a header: high to low, click again: low to high; persisted), `sortBy` (nulls last in both directions), `SortHead`, `MobileSort`, `Chip`, `Segmented`.
- **Scanner** (`Scanner.tsx`, `scan.ts`): one flat list (no band groups) sorted on the exact values shown (live score during the session). Root cause of the "random" score sort: band grouping + sorting on the close score while showing the live score + reversed rank tie-break. Filters: trend, size, stage chips with counts, confirmed, F&O, watchlist, liquid-only (default; hides poor liquidity and ETFs).
- **F&O** (`Fno.tsx`, core `foIdea`, `premiumOf`): choose Buy options / Sell options / Futures and Bullish / Bearish; each row is a concrete idea (strike, expiry, stop, target or cushion) with a 0-100 Fit and its parts. Opening a row fetches the option chain (`GET /api/market/chain/:key?expiry=`, Upstox `/v2/option/chain`, edge-cached 30 s) for premium, bid/ask, OI, IV, delta, PoP and per-lot cost/credit. **Unverified against the real Upstox response until deployed**: the parser is `parseOptionChain` in `packages/upstox`.
- **Desk**: tabs ⚡ Momentum starting (default), Best setups, Large caps, Fresh, with sortable headers.
- **MCP**: `find_setups` (views all/starting/best/fresh/pullback/large/momentum, direction, size, sort_by/order), new `momentum_scan`, `explain_metrics`; `fno_setups` takes `play` + `direction` (old `side` still accepted) and `with_premium`; every stock row carries stage, momentum_starting_now, score_change_5d, size, has_fno, live rank.

## MCP v3: decision tools and the connector icon (2026-12-10)

- New tools: `top_buys` (confirmed, liquid, not extended, health STRONG/OK, R:R >= 1; ranked by win x R:R then `bestSetupOrder`; entry zone, stop, target, reason), `portfolio_review` (holdings or transactions through core `holdingsOf` / `valueHoldings` / `summarize`; per position `healthOf` + `actionFor` + Kijun trail / `stopOf`; action first), `trend_health`. `discuss_opportunities` and INSTRUCTIONS point at them. Tests in `packages/mcp/test` (fixture and consistency against the web functions).
- Connector logo: `serverInfo` now has `icons` (absolute URLs from the request origin), `websiteUrl`, `description`; protocol `2025-11-25` accepted (older versions still negotiate). `apps/web/public/favicon.ico` (PNG-in-ICO, `npm run gen:favicon`). `GET /api/mcp` returns HTML/JSON with icon links (405 only for `Accept: text/event-stream`). **Unverified:** whether Claude's connector UI reads `serverInfo.icons` or a domain favicon service; if the cube stays after deploy, remove and re-add the connector (docs/MCP.md).

## Accounts on Supabase, per-person books, new UI (2026-12-10)

**Supabase project.** "Ichimoku Scanner", ref `rqdpsnheptkbuixddcgx`, region ap-south-1, URL `https://rqdpsnheptkbuixddcgx.supabase.co`.
- The publishable key is in `apps/web/src/supabase.ts`; it can be overridden with `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY`.
- Market data stays on Cloudflare (D1 + worker). Only per-person data lives in Supabase.
- Design notes: `docs/ACCOUNTS-PLAN.md`.

**Schema.** File `supabase/migrations/20261210120000_accounts.sql`; it is applied to the live database.
- Tables: `profiles`, `watchlist`, `trades`, `alert_prefs`, `push_subs`, `alert_state`, `notifications`, `roster`.
  - `trades` has `book` real/paper, one row per buy or sell.
  - `roster` holds the 3 known people, is readable by the service role only, and pre-fills the People page.
- RLS is on everywhere. Owners have full access to their own rows. `app.is_admin()` (security definer, private `app` schema) gives the admin read access to all rows.
- Default grants were revoked and re-granted explicitly. On `notifications`, people can only update `read_at` (column grant) and delete their own rows.
- Sign-up is closed in the `on_auth_user_created` trigger. It raises unless the user was made by the admin function (`app_metadata.display_name`), or the email is on the roster and confirmed (a dashboard "Add user" with Auto Confirm).

**Edge functions** (both `verify_jwt=false`; they check auth themselves; redeploy with the Supabase MCP `deploy_edge_function` or `supabase functions deploy <name> --no-verify-jwt`):
- `login`: GET lists active names. POST `{id, password}` looks up the email server side and returns the session. Emails never reach the browser.
- `admin-users` (v2): list, create, update (rename, role, password, active). Deactivating bans the user. Admin only.

**Web.**
- `supabase.ts`: session store, sign-in by name, View as.
- `userdata.ts`:
  - trades and notifications queries
  - watchlist and alert prefs synced to Supabase; the store is a local cache
  - one-time import of the old local watchlist and paper trades
- `positions.ts`:
  - `useBook` (holdings via core `holdingsOf` / `valueHoldings` / `summarize`)
  - `useMyStocks` (watchlist plus open positions, with `healthOf` and the next step)
- `trade.tsx`: StockPicker, TradeDialog (live or manual price, partial and full sells), ImportDialog (CSV in the sheet's Transactions format with a Symbol column; auto-match and per-row fix).
- Pages:
  - `Book.tsx`: Portfolio and Paper trades.
  - `MyLists.tsx`: Watchlist and the Alerts inbox (relevance, next step, filters).
  - `People.tsx`: admin.
  - `Login.tsx`.
  - `Overview.tsx`: Dashboard top with portfolio KPIs, **Top buys now** (same rules as MCP `top_buys`) and Needs attention.
- `router.tsx`: auth gate, grouped sidebar, user menu, View as banner. Route pages are lazy, so the initial JS is about 196 KB gzip.
- Lab and the old localStorage paper engine are removed. Emoji and decorative glyphs are removed; sort arrows stay.

**Core.**
- `holdings.ts`: average cost like the sheet, peak-capital invested, XIRR, CSV parse/export.
- `health.ts`: STRONG / OK / WEAK / EXIT with hysteresis, `personalAlerts` with relevance 0-100, `actionFor`.

**Alert job.** `packages/pipeline/src/alerts.ts` reads people, holdings, watchlists, prefs and push_subs from Supabase over PostgREST. It writes `notifications` (deduped per kind, key and IST day) and pushes only newly inserted rows. It needs the GitHub secret `SUPABASE_SECRET_KEY`.
- The old "new BUY SETUP" server alerts are gone; trend-health alerts replace them. The browser still shows setup changes while open.
- A deleted notification can fire again the same day.

**Owner to-do.**
1. Push.
2. Create the admin login in the dashboard (SETUP.md, Accounts).
3. Turn off "Allow new users to sign up".
4. Add GitHub secrets `SUPABASE_URL`, `SUPABASE_SECRET_KEY` (sb_secret_...), `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (see the evening section).
5. Create Aveek's and Tanay's accounts from People.

**Not verified.**
- Pages behind sign-in were type-checked and built, but not clicked through in a browser, because no account existed yet. The sign-in screen was checked against the live `login` function.
- The alert job's PostgREST calls were tested against a fake, not the live project.

**Advisor note.** `public.rls_auto_enable()` (created by Supabase, not this repo) is a security-definer function executable by anon and authenticated. Review it in the dashboard if you do not use it.

## Fixes and polish, evening of 2026-12-10

- **CSP:** `apps/web/public/_headers` `connect-src` now allows `https://*.supabase.co` and `wss://*.supabase.co`. Without it sign-in (`functions/v1/login`) was blocked.
- **CSV import:** `parseAmount` (`core/holdings.ts`) strips every character except digits, `.` and `-`, so a rupee sign mangled to `?` (non-UTF-8 export) no longer gives "price missing".
- **Stock search covers NSE and BSE:** `apps/web/public/symbols.json` (8.7k shares: NSE EQ/BE/BZ/SM/ST/SZ/IL, BSE share groups only, no bonds or G-secs) is built by `npm run symbols -w @ichimoku/pipeline` from the Upstox masters; `StockPicker` in `trade.tsx` merges it behind the scanned rows and also searches the BSE scrip code. Rebuild and commit it when new stocks list. CSV import still matches only scanned stocks.
- **Portfolio cards match the owner's Google Sheet** ("Stock Investment Ledger", Active Portfolio tab; formulas read from it): capital invested = peak of running net money with trades sorted by date then **row order** (not buys first); cash from sales = peak - (buys - sells); absolute return = current value + cash from sales - capital; today % base = value now + today's sale money of held stocks - day P&L; XIRR closing flow = current value + cash from sales, no 30-day minimum. `order()` in holdings.ts now ties on `createdAt` then input order, and `useTradeMutations.add` stamps rows 1 ms apart so an import keeps row order. **Existing imported trades share one timestamp: delete and re-import them.** Test fixture mirrors the sheet (peak 74,862.35, cash from sales 35,134.35). **XIRR decided (2026-12-10 night): corrected.** The sheet adds cash from sales to the closing flow although every sale is already a dated inflow, so sales count twice (about 13,800% vs about 190% for the same data). `summarize` now closes with the current value only.
- **Score "4 vs 7" explained:** the snapshot is dated by the last completed bar (9 Dec); after the close, a quote from 10 Dec makes `toBoardRow` score today's finished bar live (`isNewSession`), so it reads 7 until the 17:00 daily snapshot publishes. `News.tsx` now uses the same live score. The Dashboard subtitle says when scores are provisional. At 22:16 IST the 17:00 Daily snapshot had still not published: check its Actions run.
- **UI:** dark mode is true black (`index.css` tokens, theme-color `#000000`). Indices moved from the Dashboard into a thin ticker under the header (`IndexStrip.tsx`, arrows, green up / red down, VIX inverted). Dashboard blocks renamed for clarity: **Top buys now** (strict, ranked by win x R:R), **Full trade plans** (every gate passed, with entry/stop/targets), **Momentum starting** (earlier, looser screen).
- **Push:** a VAPID key pair was generated. The public key is committed at `apps/web/public/vapid-public-key.txt` and `push.ts` falls back to it when the Worker has no `VAPID_PUBLIC_KEY`. The private key is only in the git-ignored `.secrets/vapid.env` on the owner's computer (`.secrets` and `.cache` are in `.gitignore`). Settings has a "Send test" button. **Push still sends nothing until the owner adds the GitHub Actions secrets** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY` (the `sb_secret_...` key, not the publishable one). Not tested end to end.

## One picks list, phone shell, instant updates (2026-12-10 night)
- **One list:** `core/picks.ts` `todaysPicks` classifies every liquid bullish stock once: BUY (old Top buys rules), EARLY (momentum starting), ALMOST (confirmed, fails exactly one named rule, shown as `blocker`). Dashboard `Picks.tsx` (tabs Buy now / Early / Almost + size filter) replaced Top buys and the Desk "Top setups" board; cards on phones, sortable table from `sm`. Full trade plans is a collapsed section. The MCP `top_buys` keeps its own copy of the same rules (consistency test covers it).
- **App shell:** `router.tsx` is one screen tall (`h-dvh`); only `<main id="app-scroll">` scrolls, so the header, index strip and the bottom bar never move. Bottom bar: Dashboard, Scanner, F&O, Portfolio, More (opens the drawer, which has every page, theme, sign-out). Scanner's virtualizer uses that element (`useVirtualizer`, not the window). Dev only: `window.__session` lets you fake a login to check layouts.
- **Updates on a normal refresh:** `main.tsx` registers the service worker (`registerSW`, skipWaiting + clientsClaim), re-checks on focus and every 15 min, and reloads once when a new build activates.
- Verified at 375 px on every page (no sideways overflow), 1024 px Dashboard; `npm run check`, tests and bundle budget (196 KB) pass. Not verified: real signed-in data, iOS Safari.

## Session dates, Portfolio Today, alerts clear (2026-12-11)
- **Root cause of the date flipping and the wrong Portfolio "Today":** every quote's `ts` was the time the worker FETCHED it, not the trade time, and the Portfolio used the snapshot's own older close pair. With the snapshot still dated 9 Dec, a price fetched after midnight looked like "a later session" or not depending on the clock and on whether the quote request had succeeded. Fixes: the worker reads the live bar date from Upstox (`live_ohlc.ts`, most common IST date across stocks) and sends it as `session` (all-quotes field `d`, and per quote). Core `previousClose` / `isNewSession` use `session` when present (old clock rule otherwise). The web keeps the last good all-quotes payload in localStorage (`ichimoku-quotes-all`) so a slow or refused request never drops scores back to the snapshot's date. Portfolio "Today" now uses `priceView` (same previous close as every screen) and counts trades of the last SESSION as today's; the tile names the session. Dashboard (phone) shows "Scores as of <date> close".
- **Unverified against live Upstox:** that `live_ohlc.ts` is in ms and is the live bar date (guarded: ignored if outside the last 7 days, then the clock rule applies). Check `/api/market/quotes/all` has `d` after the next deploy.
- **The real fix for stale scores is the daily pipeline:** the last published snapshot is from 10 Dec 13:06 IST (bars to 9 Dec); the 17:00 IST run never published. Check the Actions run "Daily snapshot".
- **Alerts:** no in-app pop-ups; alerts go to the bell and the Alerts page (system notification only when the tab is hidden, push when the app is closed). **Clear all** (bell and Alerts page) saves `clearedAt` in the person's synced alert prefs, so every device hides the same alerts; server rows are kept so the job's dedupe does not re-announce them. Other devices pick it up within a minute. Watchlist and trades are never touched.

- **Day P&L for new shares (2026-12-11):** shares bought in the current session (or after it) start from the price paid (`boughtToday`, date >= session), older shares from the previous close. Session = the quote session, else the clock fallback `sessionDate.ts`. Tests in holdings.test.ts.

## Daily run hardening, admin-only backend info (2026-12-11)
- **Why the run was slow:** the Actions candle cache was never saved. `npm run -w packages/pipeline` runs from the package folder, so the relative `.cache` was `packages/pipeline/.cache`, not the folder the workflow caches (repo list of caches had only npm and gitleaks). Every run refetched ~1,600 stocks' history (`refetched: 1200` in stats, `toppedUp: 0`). `cli.ts` now uses the repo-root `.cache` (logs "candle cache: N stocks loaded"), the workflow uses `actions/cache/restore` + `actions/cache/save` with `if: always()` (a failed or timed-out run keeps its progress), `timeout-minutes: 50`, and progress is logged every 100 stocks. Expect the next run after one warm-up to take a few minutes (top-up uses the live OHLC bar, no history calls).
- **Schedule:** 17:05, 18:00, 19:30, 22:00 IST (Mon-Fri) plus Sunday 09:00 IST full refetch. Scheduled runs pass `--if-needed`: they exit at once when `/api/health` `snapshotDate` already holds `expectedSession` (core `time.ts`, holidays from Upstox). Manual runs always run.
- **Guards:** ingest returns 409 when a complete publish goes back in date or drops below 85% of the stored rows (`?force=1` overrides). Ingest writes a small `meta` blob; health returns `snapshotDate`, `snapshotComplete`, `snapshotRows`. Run summary (GITHUB_STEP_SUMMARY) lists stage times.
- **Who sees what:** everyone gets `DataBanner` ("Scores are out of date ...") when the snapshot is older than `snapshotStaleness` allows (provider session caps it, so holidays never warn falsely). Admin only: Partial snapshot / freshness chips, Live-data badge, Upstox reconnect banner, "run the GitHub Action" hints, Settings "Data and connection". Others get "The daily scores are being prepared" when there is no snapshot.
- CI had been failing on lint because scratch scripts in `.cache` were tracked; untracked now and eslint ignores `.cache`.

## Push alerts run in Supabase (2026-12-11)
- Edge function `push-alerts` (source `packages/pipeline/src/edge.ts`, bundled by `npm run build:edge` into `supabase/functions/push-alerts/index.ts`; redeploy the bundle after any change to alerts/core). It reuses `runAlerts`, reads accounts straight from the database, takes prices and the snapshot from the public site API (no Upstox token), and sends Web Push to EVERY subscribed device of each person. `verify_jwt` is off; every call must carry `x-cron-secret` (Vault `cron_secret`). pg_cron job `ichimoku-push-edge` calls it every 5 minutes 08:30-16:25 IST on weekdays (it does nothing unless NSE is open); `ichimoku-push-closes-1/2` run the after-close trend-health pass. Migration `20261211130000_push_edge.sql`.
- **Owner step:** `select vault.create_secret('<VAPID private key>', 'vapid_private_key');` (the same private key as the GitHub secret VAPID_PRIVATE_KEY). Until it exists the function refuses to run (an alert must never be recorded as "told" without being pushed). Test without sending: `select app.call_push_function('{"dry":true}');` then `select id,status_code,content from net._http_response order by id desc limit 3;`.
- The web app offers (once per device) to install and to turn alerts on (`install.tsx`); the push subscription is per device, so each device gets its own.
- GitHub `Push alerts` workflow is now manual/fallback only.

## Timers moved to Supabase (2026-12-11)
- GitHub's scheduler ran the Push alerts job 3 times in two days, so phone push never fired. `supabase/migrations/20261211120000_cron_dispatch.sql` (applied to project rqdpsnheptkbuixddcgx) schedules pg_cron jobs that call `app.dispatch_workflow()`, which POSTs a `workflow_dispatch` to GitHub (push alerts every 10 min 09:15-15:20 IST; snapshot at 17:05, 18:00, 19:30, 22:00 IST with `if_needed`; Sunday 09:00 IST full refetch). The GitHub `schedule:` triggers stay as a backup (concurrency prevents overlap, dedupe keys prevent duplicate alerts).
- **One manual step:** create a fine-grained GitHub token (this repo only, Actions: read and write) and save it with `select vault.create_secret('<token>', 'github_dispatch_token');` in the Supabase SQL editor. Until then every call is a no-op. Check answers with `select * from app.dispatch_log;` (204 = started).
- `pipeline.yml` has a new `if_needed` input for these calls.

## Immediate next steps
1. Owner pushes latest commits; Pages redeploys. Then do the Supabase owner to-do above.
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
`npm run check` (typecheck, lint, tests, build) then `node tools/check-bundle-size.mjs` (initial JS budget 200 KB gzip, currently about 196 with Supabase; route pages are lazy). Local Pages run: `npx wrangler pages dev apps/web/dist --port 8788 --d1 DB=<id>`.
