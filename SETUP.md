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

## Accounts (Supabase project "Ichimoku Scanner", ref `rqdpsnheptkbuixddcgx`)

Nobody can sign up. People sign in by picking their name and typing a password. Emails are kept on the account only for your records.

1. **Create your own admin login (once).** Supabase dashboard → Authentication → Users → **Add user** → *Create new user*:
   - email `hiterist13519@gmail.com`
   - choose your password
   - tick **Auto Confirm User**

   The database recognises this email from the roster and makes the account **Hitesh Kumar Bhuwalka, admin**. Any other email is refused.
2. **Close public sign-up.** Authentication → Sign In / Providers → turn off **Allow new users to sign up**. The database already blocks it; this is a second lock.
3. **Add the others.** Sign in on the site → People. Aveek Agarwal and Tanay Saraf are listed under **Ready to add**: click **Create account**, set a password, and share it with them yourself. They can change it in Settings.
4. **Let the alert job read accounts.** In GitHub Actions secrets, add:
   - `SUPABASE_SECRET_KEY`: Supabase → Project Settings → API Keys → *Secret keys*, an `sb_secret_...` key. Never put this key in the web app.
   - `SUPABASE_URL` (optional): `https://rqdpsnheptkbuixddcgx.supabase.co`

   The web app only uses the publishable key, which is safe in the browser.

You can reset a password, rename someone, deactivate them, or use **View as** (read only) from People. Deactivating keeps their data.

## 5. Push alerts with the browser closed (optional, 5 minutes)

1. The key pair is already made. The **public** key is committed as `apps/web/public/vapid-public-key.txt` (the site reads it from there, so Cloudflare needs no variable). The **private** key is in the git-ignored `.secrets/vapid.env` on the computer that made it; never commit it. To start over: `node tools/gen-vapid.mjs`, replace the public key file, update both GitHub secrets, and turn alerts on again on every device.
2. GitHub → Settings → Secrets and variables → Actions: add `VAPID_PUBLIC_KEY` (same value as the file) and `VAPID_PRIVATE_KEY` (from `.secrets/vapid.env`), and optionally `VAPID_SUBJECT` (an https URL or `mailto:` address; defaults to `INGEST_URL`). Also needed: `SUPABASE_URL` and `SUPABASE_SECRET_KEY`.
3. Optional: if you also set `VAPID_PUBLIC_KEY` on Cloudflare Pages, it must be the same value.
4. On each phone/computer: open the site → Settings → **Alerts when the browser is closed** → Turn on, and allow notifications. On iPhone, first Share → Add to Home Screen and open it from there (iOS 16.4+).
5. Test: Actions → **Push alerts** → Run workflow. It needs `SUPABASE_SECRET_KEY` (see Accounts). Every alert lands in each person's Alerts inbox; devices with push turned on also get a notification. Outside market hours it sends nothing on purpose.

The **Push alerts** workflow runs every 10 minutes during NSE hours (GitHub can start scheduled runs a few minutes late) and once after the Daily snapshot for buy-setup changes. It costs about 800 Actions minutes a month: free on a public repo; a private repo on the free plan has 2,000. Without the VAPID secrets it logs "skipped" and exits cleanly.

## If something looks wrong
- Open `/api/health`: it shows `mode` (demo/live), D1 status and when the snapshot was last written.
- Scanner says "No scanner data yet": the workflow has not run or `INGEST_*` values do not match.
