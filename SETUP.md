# Setup: 4 steps, about 15 minutes

Everything is free; no card needed anywhere.

## 1. Upstox developer app (https://account.upstox.com/developer/apps)

Create an app with:

| Field | Value |
|---|---|
| App name | `Ichimoku Scanner` |
| Redirect URL | `https://ichimoku.hcubist.com/api/auth/callback` |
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

## 3. Cloudflare Pages (what you already created: `ichimoku.hcubist.com`)

Project → Settings → Build:

| Setting | Value |
|---|---|
| Production branch | `main` |
| Framework preset | None |
| Build command | `npm run build` |
| Build output directory | `apps/web/dist` |
| Root directory | `/` (empty) |

The build also produces the API (`_worker.js`) and the D1 binding `DB` comes from `wrangler.jsonc`. If the dashboard does not pick it up: Settings → Bindings → add D1 database `ichimoku` as `DB`.

Then Settings → Variables and Secrets (Production) → add these as **Secrets**:

| Secret | Value |
|---|---|
| `UPSTOX_ANALYTICS_TOKEN` | the Analytics token from step 1 |
| `UPSTOX_API_KEY` | API key from step 1 (only for the daily "Log in with Upstox") |
| `UPSTOX_API_SECRET` | API secret from step 1 (same) |
| `TOKEN_ENCRYPTION_KEY` | random value from step 2 |
| `INGEST_SECRET` | the other random value from step 2 |

Your site URL is `https://ichimoku.hcubist.com`. Upstox Redirect URL: `https://ichimoku.hcubist.com/api/auth/callback`.

Deploy without GitHub (alternative): `npx wrangler login`, then `npm run build` and `npx wrangler pages deploy apps/web/dist --project-name ichimoku-bl3`.

## 4. GitHub (repo → Settings → Secrets and variables → Actions → New repository secret)

| Secret | Value |
|---|---|
| `UPSTOX_ANALYTICS_TOKEN` | same Analytics token |
| `INGEST_URL` | `https://ichimoku.hcubist.com` |
| `INGEST_SECRET` | same value as in Cloudflare |

Then Actions → **Daily snapshot** → Run workflow. The most liquid stocks show up in the scanner within minutes; the full run takes about an hour and then repeats every weekday at 17:00 IST.

## 5. Push alerts with the browser closed (optional, 5 minutes)

1. On your computer, in the repo folder: `node tools/gen-vapid.mjs`. It prints `VAPID_PUBLIC_KEY=...` and `VAPID_PRIVATE_KEY=...`. Make them once; changing them later forces every device to turn alerts on again.
2. Cloudflare Pages → Settings → Variables and secrets (Production): add `VAPID_PUBLIC_KEY` (plain text is fine; it is public). Redeploy.
3. GitHub → Actions secrets: add `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (the private key goes **only** here), and optionally `VAPID_SUBJECT` (an https URL or `mailto:` address push services can contact; defaults to `INGEST_URL`).
4. On each phone/computer: open the site → Settings → **Alerts when the browser is closed** → Turn on, and allow notifications. On iPhone, first Share → Add to Home Screen and open it from there (iOS 16.4+).
5. Test: Actions → **Push alerts** → Run workflow. The log says `push: N subscriber(s), market open/closed`. Outside market hours it sends nothing on purpose.

The **Push alerts** workflow runs every 10 minutes during NSE hours (GitHub can start scheduled runs a few minutes late) and once after the Daily snapshot for buy-setup changes. It costs about 800 Actions minutes a month: free on a public repo; a private repo on the free plan has 2,000. Without the VAPID secrets it logs "skipped" and exits cleanly.

## If something looks wrong
- Open `/api/health`: it shows `mode` (demo/live), D1 status and when the snapshot was last written.
- Scanner says "No scanner data yet": the workflow has not run or `INGEST_*` values do not match.
