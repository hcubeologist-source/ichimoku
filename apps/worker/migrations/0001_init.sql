-- Additive and idempotent. One row per blob keeps D1 reads/writes tiny on the free plan.
CREATE TABLE IF NOT EXISTS blobs (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
