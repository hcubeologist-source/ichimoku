# Setup: 4 steps, about 15 minutes

Everything is free; no card needed anywhere.

## 1. Upstox developer app (https://account.upstox.com/developer/apps)

Create an app with:

| Field | Value |
|---|---|
| App name | `Ichimoku Scanner` |
| Redirect URL | `https://ichimoku-scanner.<YOUR-SUBDOMAIN>.workers.dev/api/auth/callback` (see step 3 for your subdomain; you can edit it later) |
| Postback URL | leave empty (or the same host, `/api/postback`; unused) |
| Description | `Personal swing-trading scanner (read-only market data)` |
| App type | Individual / personal use |

Save, then copy the **API key** and **API secret**.
Then open the **Analytics** tab, click **Generate Token**, and copy it. It is read-only, free and valid for 1 year. It is the only thing the scanner really needs.

## 2. Make three random values

Run in PowerShell (twice for two different values):

```powershell
[Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 }) -as [byte[]])
```

Use one as `TOKEN_ENCRYPTION_KEY` and the other as `INGEST_SECRET`.

## 3. Cloudflare (Workers & Pages → Create → Import a repository → this repo)

- Build command: `npm run build`   Deploy command: `npx wrangler deploy`   Root: `/`
- After the first deploy your URL is `https://ichimoku-scanner.<subdomain>.workers.dev`. Put that into the Upstox Redirect URL above.
- Worker → Settings → Variables and Secrets → add these as **Secrets**:

| Secret | Value |
|---|---|
| `UPSTOX_ANALYTICS_TOKEN` | the Analytics token from step 1 |
| `UPSTOX_API_KEY` | API key from step 1 (only for the daily "Log in with Upstox") |
| `UPSTOX_API_SECRET` | API secret from step 1 (same) |
| `TOKEN_ENCRYPTION_KEY` | random value from step 2 |
| `INGEST_SECRET` | the other random value from step 2 |

The D1 database `ichimoku` is already created and the table exists. It is bound in `wrangler.jsonc`.

## 4. GitHub (repo → Settings → Secrets and variables → Actions → New repository secret)

| Secret | Value |
|---|---|
| `UPSTOX_ANALYTICS_TOKEN` | same Analytics token |
| `INGEST_URL` | `https://ichimoku-scanner.<subdomain>.workers.dev` |
| `INGEST_SECRET` | same value as in Cloudflare |

Then Actions → **Daily snapshot** → Run workflow. The most liquid stocks show up in the scanner within minutes; the full run takes about an hour and then repeats every weekday at 17:00 IST.

## If something looks wrong
- Open `/api/health`: it shows `mode` (demo/live), D1 status and when the snapshot was last written.
- Scanner says "No scanner data yet": the workflow has not run or `INGEST_*` values do not match.
