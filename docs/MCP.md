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
| `market_overview` | Regime with reasons, trend breadth, buy setups today and what blocks the rest, the historical record of all signals, accuracy of the upside numbers |
| `find_setups` | Ranked setups. Views: `best`, `fresh`, `pullback`, `momentum` (live). Each with score, upside, risk, reward:risk, win chance, today's move |
| `analyze_stock` | One stock in full: live score, the six metrics, trade plan (entry, stop, targets, every gate and why), historical odds, ranking reasons, news with impact |
| `compare_stocks` | Side by side for 2-10 symbols |
| `search_stocks` | Find a symbol by name |
| `market_news` | Recent news with expected impact, optionally per stock or high-risk only |

Prompt `discuss_opportunities` (optional focus) walks the assistant through: regime, shortlist, plans, risks, then a summary table and the questions to answer before buying.

Try: *"Use the ichimoku tools: how is the market today, and which 3 setups have the best reward for the risk? Be honest about the historical record."*

## The six numbers (same on the Scanner, the Desk and in MCP)

- **Score** (0-7): Ichimoku trend quality. Live during the session, confirmed at the close.
- **Upside**: how far this stock typically ran after its own past signals (blended with all stocks), and by when.
- **Risk**: distance to the stop (just under Kijun or 1.75 ATR, whichever is tighter; never less than one normal day's range).
- **Reward**: upside ÷ risk.
- **Win**: share of past signals that reached +5% before the stop.
- **Today**: live move.

"Best setups" = confirmed, score 6+, liquid, not more than 6% above Kijun, ranked by reward × win chance.
