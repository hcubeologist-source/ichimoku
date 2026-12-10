# Talk to the scanner from Claude, ChatGPT or any AI tool (MCP)

The scanner is an MCP server, so an AI assistant can read the market regime, the ranked setups, the trade plans and the news, then discuss them with you. Everything is **read-only**: the assistant cannot trade or change anything.

## Option A: remote connector (works on claude.ai, Claude Desktop and mobile, ChatGPT, Cursor)

URL: **`https://ichimoku.hcubist.com/api/mcp`** (available once this commit is deployed). No login needed: it serves the same public data as the website.

- **Claude** (claude.ai or Desktop): Settings > Connectors > Add custom connector > paste the URL. In a chat, turn the connector on from the tools menu.
- **ChatGPT**: Settings > Connectors > Advanced > Developer mode, then Create > paste the URL (auth: none).
- **Cursor / VS Code / other clients**: add an HTTP MCP server with that URL, e.g. in `mcp.json`:
  ```json
  { "mcpServers": { "ichimoku": { "url": "https://ichimoku.hcubist.com/api/mcp" } } }
  ```

### The connector shows the wrong logo (a cube, the hcubist.com icon)

The server tells clients its own logo three ways: `serverInfo.icons` in the MCP `initialize` answer (spec 2025-11-25; absolute URLs to `/icon-512.png`, `/icon-192.png`, `/favicon-32.png`, `/favicon.svg`), a real `/favicon.ico` on `ichimoku.hcubist.com` (16-256 px, rebuilt with `npm run gen:favicon` from `apps/web/public/icon-512.png`), and `GET /api/mcp` from a browser, which returns a small page (or JSON) with `<link rel="icon">` tags and a `Link` header. An MCP client asking `GET /api/mcp` for an event stream still gets 405, as the spec allows.

Clients cache the icon when the connector is added. After this is deployed, if Claude still shows the cube: Settings > Connectors > the connector > **Remove**, then **Add custom connector** again with the same URL (and turn it on again in chats). Whether a given client reads `serverInfo.icons` or only the domain favicon is up to that client.

## Option B: local server (Claude Code, Claude Desktop config file, any stdio client)

```
npm run build:mcp
```
Then point the client at `node D:/Github/ichimoku/packages/mcp/dist/ichimoku-mcp.mjs`. Claude Code:
```
claude mcp add ichimoku -- node D:/Github/ichimoku/packages/mcp/dist/ichimoku-mcp.mjs
```
Claude Desktop (`claude_desktop_config.json`):
```json
{ "mcpServers": { "ichimoku": { "command": "node", "args": ["D:/Github/ichimoku/packages/mcp/dist/ichimoku-mcp.mjs"] } } }
```
It reads the deployed site's public API. Set `ICHIMOKU_URL` to use another deployment.

## What the assistant can do

| Tool | What it returns |
|---|---|
| `top_buys` | **What to buy now**: confirmed bullish, liquid, not extended, healthy trend, ranked by win chance x reward:risk. Each pick has an entry zone, stop, target, risk %, reward:risk, win %, typical sessions, stage, size and a one-line reason. Filters: `size`, `min_score`, `max_risk_pct`, `min_reward_to_risk` |
| `portfolio_review` | **Your portfolio**: pass holdings (symbol, qty, avg_price, optional stop/target) or your buy/sell transactions. Live P&L, weight, trend health (Strong / Holding / Weakening / Exit signal with reasons), the next step for each, a trailing stop, and a summary (P&L, realized, XIRR). What needs action comes first. Nothing is stored |
| `trend_health` | Health level and reasons for a list of symbols, with the Kijun trailing stop and the score now vs at the last close |
| `market_overview` | Market status, regime with reasons, trend breadth, buy setups today and what blocks the rest, the historical record of all signals, accuracy of the upside numbers |
| `find_setups` | Scans every stock with live prices. Views: `all`, `starting` (trends forming now), `best`, `fresh`, `pullback`, `large` (100 most traded), `momentum`. Filter by `direction`, `size`, `fno_only`; sort by any column with `sort_by` + `order`. Each row: score, stage, momentum_starting_now, score_change_5d, size, rvol, upside, risk, reward:risk, win chance, rank |
| `momentum_scan` | The earliest signals: trends turning right now (live cloud breakout or score jump on 1.3x+ volume, day move still 0.5-6%). Outside market hours: the daily "starting" stage |
| `explain_metrics` | How each number is calculated and how to use it (the same text as the info buttons in the web app) |
| `analyze_stock` | Any symbol in full: quote, Ichimoku lines and cloud, score breakdown (live and close), the six metrics with inputs, a trade plan with every gate (`blocked` + failing gates when it does not pass), levels, events, signal history, news, optional candles |
| `fno_setups` | F&O ideas for a chosen play: `buy_options` (ATM call/put, early trends first), `sell_options` (put below support / call above resistance, with cushion), `futures` (per-lot ₹ risk and reward). `direction` bullish/bearish, a 0-100 `fit` with its parts, and live premium (LTP, bid/ask, OI, IV, PoP, cost or credit per lot, breakeven) with `with_premium` |
| `check_position` | A position you hold: P&L, distance to target and stop, historical odds of target before stop, suggested stops, realistic target, Ichimoku exit conditions, factual summary |
| `compare_stocks` | Side by side for 1-10 symbols, same fields as `find_setups` |
| `search_stocks` | Find a symbol by name |
| `market_news` | Recent news with expected impact, optionally per stock or high-risk only |

Full field list and deprecations: the MCP section of the root `README.md`.

Prompt `discuss_opportunities` (optional focus) walks the assistant through: regime, `top_buys`, plans, risks, your portfolio (`portfolio_review`) if you share it, then a summary table and the questions to answer before buying.

Try:
- *"Use the ichimoku tools: how is the market today, and what are the top 5 buys right now? Be honest about the historical record."*
- *"Review my portfolio with the ichimoku tools: INFY 20 @ 1480, TATAMOTORS 50 @ 960 stop 900, HDFCBANK 10 @ 1650. What needs action?"*

## The six numbers (same on the Scanner, the Desk and in MCP)

- **Score** (0-7, whole points): Ichimoku trend quality. Live during the session, confirmed at the close. Moderate volume adds a half point that is kept in `score_points` but not shown.
- **Upside**: how far this stock typically ran after its own past signals (blended with all stocks), and by when.
- **Risk**: distance to the stop (just under Kijun or 1.75 ATR, whichever is tighter; never less than one normal day's range).
- **Reward**: upside ÷ risk.
- **Win**: share of past signals that reached +5% before the stop.
- **Today**: live move against the previous close, signed (negative = down).

"Best setups" = confirmed, score 6+, liquid, not more than 6% above Kijun, ranked by reward × win chance.
