# Deployment (Cloudflare Workers Builds)

1. Push this repo to GitHub.
2. Cloudflare dashboard → Workers & Pages → Create → Import a repository → select it.
   Build command `npm run build`, deploy command `npx wrangler deploy`, root `/`. Pushes to `main` deploy; PRs get preview URLs.
3. Create resources and paste their ids into `wrangler.jsonc` (templates are commented there):
   ```
   npx wrangler d1 create ichimoku
   npx wrangler kv namespace create CACHE
   ```
4. Set secrets (never in git): `npx wrangler secret put UPSTOX_API_KEY` (and `UPSTOX_API_SECRET`, `TOKEN_ENCRYPTION_KEY`, optional `UPSTOX_ANALYTICS_TOKEN`, `GATEWAY_URL`, `GATEWAY_HMAC_SECRET`). Generate the encryption key with `openssl rand -base64 32`.
5. Put the whole app behind Cloudflare Access (Zero Trust → Access → Applications) before enabling any order route (phase 8).

Local: `npm run dev:web` (Vite, proxies `/api` to `:8787`) and `npm run dev:worker`. Local secrets go in `apps/worker/.dev.vars` (gitignored); see `.env.example`.

Without Upstox credentials the app runs in labelled **Demo mode**. `/api/health` reports `mode`, D1 status and (from phase 3) token validity, feed authorisation, universe age and last cron success.
