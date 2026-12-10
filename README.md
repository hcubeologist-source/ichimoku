# Ichimoku Scanner

Daily Ichimoku swing-trade scanner for ~1,500 NSE/BSE stocks with live intraday scores, trade plans and a paper portfolio.
Live at https://ichimoku.hcubist.com. Architecture, operations and decisions: `HANDOVER.md`.

```
packages/core      pure TypeScript engine (Ichimoku, scores, metrics, plans, backtests)
packages/upstox    Upstox read-only client
packages/pipeline  daily snapshot build
packages/mcp       MCP server (tools for AI assistants), no dependencies
apps/worker        Hono API on Cloudflare Pages (_worker.js), includes POST /api/mcp
apps/web           React app (Desk, Scanner, F&O, Stock, News, Paper, Lab)
```

`npm run check` runs typecheck, lint, tests and build. Deploys go out on push to `main`.

## MCP

Read-only. It never places orders or calls a broker write API. Setup for Claude, ChatGPT and Cursor: `docs/MCP.md`.
Remote: `POST https://ichimoku.hcubist.com/api/mcp`. Local: `npm run build:mcp`, then `node packages/mcp/dist/ichimoku-mcp.mjs`.

**One computation.** The web app and every tool call the same core functions: `priceView` (price, previous close, day change, staleness), `rvolOf` (relative volume), `toBoardRow`/`liveScore` (live score), `displayScore` (whole points), `setupMetrics`/`stopOf` (upside, risk, reward:risk, win chance), `relevance` (rank), `buildPlan` (trade plan), and `deep.ts` (Ichimoku detail, levels, history, position odds). `packages/mcp/test/consistency.test.ts` checks the tool output against the web row for 50 stocks.

**No invented values.** A value that is not available is `null`, and a sibling `<field>_reason` (or `reason`) says why.

### Stock row (`find_setups`, `compare_stocks`, top of `analyze_stock`)

| Field | Meaning |
|---|---|
| `price`, `prev_close`, `change_abs`, `today_pct` | `today_pct = (price - prev_close) / prev_close x 100`, **signed: negative means down from previous close**. Once a new session opens, `prev_close` is the snapshot's close |
| `as_of` | Time of the price, ISO with +05:30 |
| `price_is_live`, `stale_reason` | `false` with a reason when the market is closed, the provider refused fresh quotes, or a quote is more than 5 minutes old during market hours |
| `market_status` | `pre_open`, `open`, `closed`, `holiday` or `unknown` |
| `snapshot_date`, `data_source` | Date of the last close in the snapshot; where the data came from |
| `ichimoku_score` | Whole points, -7..7 (bullish 0-7). Same number as the Scanner/Desk |
| `score_points`, `score_has_half_point` | Weighted sum including the half point for moderate volume (1.0-1.2x RVOL) |
| `score_at_last_close`, `score_points_at_last_close`, `score_is_live` | Close score; whether `ichimoku_score` is the provisional live score |
| `trend`, `confirmed_on_two_closes` | Band; conditions held on two closes |
| `upside_pct`, `expected_by_date`, `upside_typically_within_sessions` | Typical best gain after this stock's past signals (blended with all stocks) and when |
| `risk_to_stop_pct`, `stop_price`, `stop_method` | Distance to the stop: trade-plan stop if there is one, else the tighter of Kijun x 0.997 and 1.75 ATR, never less than one ATR or 1% |
| `reward_to_risk`, `win_chance_pct`, `win_chance_sample`, `setup_strength` | upside / risk; share of past signals reaching +5% before the stop; sample; reward:risk x win |
| `signal_age_sessions`, `gain_since_signal_pct`, `pct_above_kijun` | |
| `rvol`, `rvol_basis` | The one RVOL: today's volume projected to a full session (`today_projected`), or the last session's (`last_session`) |
| `rank`, `rank_position`, `rank_total`, `relevance` | Relevance points 0-100 (the app's #N), position among ranked stocks, and the parts; the parts' text uses the same values as the fields above |
| `liquidity`, `avg_traded_value_cr`, `position_in_52w_range_pct`, `trade_plan_verdict` | |

Deprecated (kept, do not use in new code): `volume_vs_normal` (same as `rvol`); `past_signals_on_this_stock` (same as `win_chance_sample`). `ichimoku_score` used to be the raw weighted sum (for example 6.5); it is now whole points and the raw value is `score_points`.

### `analyze_stock(symbol, include_candles = 0..60)`

The row above, plus:

- `quote`: price, prev_close, change_abs, today_pct, open, high, low, volume, avg_volume_20d, rvol, atr_14 (Rs), atr_pct, high_52w, low_52w, position_in_52w_pct, as_of, price_is_live, stale_reason.
- `ichimoku` (9/26/52, lines from the last completed session): tenkan, kijun, senkou_a/b (current cloud), future_senkou_a/b, cloud_top/bottom, cloud_colour_now/ahead, cloud_thickness_pct, price_vs_cloud, distance_from_cloud_pct, pct_above_tenkan/kijun, kijun_slope, chikou (vs price 26 sessions ago), last_tk_cross (type, date, vs_cloud), last_kumo_twist, upcoming_twist (within 26 sessions), last_cloud_breakout.
- `score_breakdown.live` / `.last_close`: `{score, score_points, conditions[]}`; each condition is `{name, points, maxPoints, passed, value, threshold, why}`. The score is five weighted conditions (cloud 2, Tenkan/Kijun 2, cloud colour 1, volume 1, Kijun distance 1), so `score = trunc(sum of points)`, not a count of passed conditions.
- `confirmed_on_two_closes`, `trend_started` (date, direction, sessions).
- `setup_inputs`: how each of the six metrics was computed.
- `trade_plan` for every symbol: `source` (snapshot, or computed now from candles), `verdict`, `status` (`buy_setup` or `blocked`), `failing_gates`, entry_trigger, entry_zone, do_not_buy_above, stop, stop_pct, t1, t2, holding_window_sessions, `gates[]` `{gate, passed, status, value, why, blocks_trade}`, historical_odds.
- `levels`: supports and resistances (Kijun, Tenkan, cloud edges, 60-session swings) with price and distance_pct.
- `events`: next_results_date, next_ex_date, next_board_meeting, in_holding_window (each null with a reason when unknown; results dates are not in any free source).
- `signal_history`: past_signals, hit_rates for +3/+5/+7% within 5 and 10 sessions, median/p25/p75 best gain, median max drawdown, average net result after costs.
- `news`, `candles` (when asked), `chart` link.

### `check_position(symbol, entry_price, entry_date?, target_pct | target_price, stop_price?, holding_days = 10)`

pnl_pct, pnl_per_share, target_price, distance_to_target_pct, stop_price (yours, or the trade-plan rule), distance_to_stop_pct, sessions_held/remaining, `probability` (this stock from entry and from now: target before stop within the window, with sample; pooled set where the target matches +5/6/7%), `suggested_stops` (Kijun, swing low, 1 and 1.5 ATR, plan rule; % from entry and price), `realistic_target` (scanner upside vs your target, history percentiles), `exit_conditions` (close below Kijun, inside the cloud, bearish TK cross, chikou below price, events in the window), `events`, a factual `summary` and the not-investment-advice `note`.

### `top_buys(limit = 10..30, size?, min_score = 6, max_risk_pct?, min_reward_to_risk = 1, fno_only?)`

The clean "what to buy now" list: confirmed bullish on two closes, not poor liquidity, not an ETF/fund, live score >= `min_score`, 0-6% above Kijun, trend health STRONG or OK (`healthOf`), reward:risk >= `min_reward_to_risk`, risk <= `max_risk_pct`. Ranked by `setup_strength` (win x reward:risk), then `bestSetupOrder` (whole score, strength, rank). Each of `buys[]`: position, symbol, price, today_pct, `entry_zone` (trade plan zone, else Kijun to Kijun + 6%) with `entry_zone_source`, do_not_buy_above, stop_price / stop_method / risk_to_stop_pct (`stopOf`), `target_price` = price x (1 + upside), upside_pct, reward_to_risk, win_chance_pct + sample, setup_strength, typical_sessions, expected_by_date, ichimoku_score, stage, momentum_starting_now, size, has_fno, trend_health, relevance, trade_plan_verdict, trade_plan_targets, a one-line `reason`, chart. Top level: regime (+ `regime_warning` when risk-off), `excluded` counts per rule.

### `trend_health(symbols[1..50], stops? {SYMBOL: price})`

Per stock, as the web health column and personal alerts (`healthOf`): `level` STRONG / OK / WEAK / EXIT, `label`, `reasons`, `kijun` (live; the trailing stop), pct_above_kijun, score_now vs score_at_last_close, score_is_live, cloud, stage, your_stop. Most urgent first; `not_found` lists unknown symbols.

### `portfolio_review(holdings? [{symbol, qty, avg_price, stop?, target?}], transactions? [{date, symbol, side, qty, price, charges?, stop?, target?}])`

Transactions go through `holdingsOf` (average cost; sells book realized P&L), holdings are taken as given; both are priced with `valueHoldings` and summarised with `summarize`. `positions[]` (what needs action first: stop > exit > weak > target > hold > strong > unknown): qty, avg_price, invested, price, value, pnl, pnl_pct, today_pnl, weight_pct, your_stop/target, `action_kind`, `next_step` (core `actionFor`; `hold` has its own sentence), `health` (as `trend_health`), stage, stop_kijun_trail, stop_scanner_rule (`stopOf`), `suggested_stop` (highest of yours, Kijun and the scanner stop still below the price), typical_upside_pct, distance_to_your_target_pct, attention (`relevanceOf`), chart. `summary`: capital invested, current value, unrealized / realized P&L, absolute return, today, XIRR (30+ days of transactions), counts and `needs_action`. Also `exited`, `invalid_rows`, `oversold`. Nothing is stored.

### `fno_setups(side = long | short, limit, confirmed_only = true, max_risk_per_lot_rs?)`

Stocks with NSE futures & options (about 218), as on the web **F&O** tab. Each row is the stock row above plus `fno`:
side (`long` for score 2+, `short` for -2 or less), idea (long future / ATM call, or short future / ATM put), expected_move_pct (negative for shorts) and expected_by_date, risk_to_stop_pct and stop_price (above the price for shorts), reward_to_risk, win_chance_pct and sample, lot, contract_expiry (next month when the typical move comes after near expiry), sessions_to_expiry, contract_value_rs, risk_per_lot_rs, reward_per_lot_rs, atm_strike, option_type. `margin_rs` and `option_premium` are null with a reason (not available read-only). `analyze_stock` carries the same `fno` block.

Short-side history replays the long desk rules on the mirrored price series (p -> K/p); returns map back exactly, signals match the chart's bearish signals closely but not exactly. Charges are the equity-delivery ones, so conservative for futures.
