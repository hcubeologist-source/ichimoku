# History backtest (offline research)

Replays the Ichimoku swing rules from `packages/core` (ichimoku, tradeplan, backtest, paper, charges) over the 5-minute history in
`D:\Github\day-trader-india\data\history5m`, to compare with the intraday strategy. Nothing here is imported by `apps/` or `packages/`,
so it never enters the build, and it uses no network, secrets, D1 or Supabase.

Run (from anywhere, takes a few minutes, uses 10 processes):

    powershell -File research/history-backtest/run.ps1

Stages: `prep` (daily candles) -> `evidence` (walk-forward evidence, market proxy) -> `plans` (day-by-day replay) -> `report`.
Compiled scripts go to the temp folder; results go to `out/` (git-ignored): `REPORT.md`, `results.json`, per-stock daily cache.
`conclusion.md` is the hand-written summary that `report` pastes into the top of the report.
