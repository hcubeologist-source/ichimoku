export interface Env {
  ASSETS: Fetcher;
  /** Optional: D1/KV are on Cloudflare's free plan (no card) but the app must boot without them. */
  DB?: D1Database;
  CACHE?: KVNamespace;
  UPSTOX_API_KEY?: string;
  UPSTOX_API_SECRET?: string;
  UPSTOX_REDIRECT_URI?: string;
  UPSTOX_ANALYTICS_TOKEN?: string;
  TOKEN_ENCRYPTION_KEY?: string;
  /** Shared secret for the GitHub Actions pipeline's ingest calls (phase 4). */
  INGEST_SECRET?: string;
  /** VAPID public key (base64url, 65-byte point) for push subscriptions. The private key lives only in GitHub Actions. */
  VAPID_PUBLIC_KEY?: string;
}

export type AppEnv = { Bindings: Env };
