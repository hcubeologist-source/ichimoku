# Offline history backtest. Run from anywhere: powershell -File research/history-backtest/run.ps1
# Reads only D:\Github\day-trader-india\data\history5m, writes only research/history-backtest/out. No network.
# The compiled scripts go to the temp folder so the repo linter never sees them.
$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path "$PSScriptRoot\..\..")
$N = 10
$Bin = Join-Path $env:TEMP 'ichimoku-history-bin'
New-Item -ItemType Directory -Force $Bin | Out-Null
foreach ($s in 'prep', 'evidence', 'plans', 'report') {
  npx esbuild "research/history-backtest/src/$s.ts" --bundle --platform=node --format=esm --outfile="$Bin/$s.mjs" --log-level=warning
}
function Run-Sharded($name) {
  $p = 0..($N - 1) | ForEach-Object { Start-Process node -ArgumentList "$Bin/$name.mjs", "$_/$N" -NoNewWindow -PassThru }
  $p | Wait-Process
}
Run-Sharded 'prep'
node "$Bin/evidence.mjs"
Run-Sharded 'plans'
node "$Bin/report.mjs"
