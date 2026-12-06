# Deployment (Cloudflare Workers Builds, Free plan, no card)

Everything here works on Cloudflare's **Free** plan without adding a payment method. Do not click Upgrade, and do not enable R2 or Workers Paid. D1 and KV are optional and free; the app boots without them.

1. Push this repo to GitHub.
2. Cloudflare dashboard → Workers & Pages → Create → Import a repository → select it.
   Build command `npm run build`, deploy command `npx wrangler deploy`, root `/`. Pushes to `main` deploy; PRs get preview URLs.
3. Create resources and paste their ids into `wrangler.jsonc` (templates are commented there):
   ```
   npx wrangler d1 create ichimoku      # optional until phase 4
   npx wrangler kv namespace create CACHE   # optional
   ```
4. Set secrets (never in git): `npx wrangler secret put UPSTOX_API_KEY` (and `UPSTOX_API_SECRET`, `TOKEN_ENCRYPTION_KEY`, optional `UPSTOX_ANALYTICS_TOKEN`, `GATEWAY_URL`, `GATEWAY_HMAC_SECRET`). Generate the encryption key with `openssl rand -base64 32`.
5. Put the whole app behind Cloudflare Access (Zero Trust → Access → Applications) before enabling any order route (phase 8).

Local: `npm run dev:web` (Vite, proxies `/api` to `:8787`) and `npm run dev:worker`. Local secrets go in `apps/worker/.dev.vars` (gitignored); see `.env.example`.

Without Upstox credentials the app runs in labelled **Demo mode**. `/api/health` reports `mode`, D1 status and (from phase 3) token validity, feed authorisation, universe age and last cron success.

## Upstox credentials (what you need to provide)

1. Developer Apps page → create an app → note API key/secret; set redirect URI to `https://<your-worker>.workers.dev/api/auth/callback`.
2. Same page → **Analytics** tab → Generate Token (1 year, read-only, free). Set it as `UPSTOX_ANALYTICS_TOKEN`; this alone enables all market data.
3. Secrets: `UPSTOX_API_KEY`, `UPSTOX_API_SECRET`, `TOKEN_ENCRYPTION_KEY`, `UPSTOX_ANALYTICS_TOKEN` via `npx wrangler secret put NAME`.
