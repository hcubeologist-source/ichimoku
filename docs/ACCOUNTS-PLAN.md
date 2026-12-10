# Accounts, portfolios, paper trades and personal alerts

Design for turning the scanner into a private desk for 3 people (admin + 2 members), with per-person watchlist,
real investments (like the "Stock investment" Google Sheet), simple paper trades, and alerts that warn when a stock
someone holds or watches is breaking down. Written 2026-12-10. Nothing here is built yet.

## 1. What stays where

| Data | Lives in | Why |
|---|---|---|
| Market data: snapshot, quotes, candles, news, F&O, MCP | Cloudflare (Pages + D1), unchanged | Same for everyone; already cached and rate-limit safe |
| People, watchlists, transactions, paper trades, alert prefs, push subscriptions, notification history | **Supabase** project `Ichimoku Scanner` (`rqdpsnheptkbuixddcgx`, ap-south-1) | Per person, needs login and row-level security |

The browser talks to Supabase directly (supabase-js, anon key, RLS does the protection). Only two things need the
**service role key**, and it never reaches the browser: creating/resetting users (a Worker route) and the alerts job
(GitHub Actions). The current sync-code system (`/api/sync/:code`, `u:<hash>` blobs) is retired after import.

## 2. Login: pick your name, type your password

Supabase Auth needs an email per account, so names map to accounts like this:

- **Admin**: Hitesh Kumar Bhuwalka, real email (the Gmail given by the owner), so password recovery works.
- **Members**: an internal address the person never sees, e.g. `aveek-agarwal@members.ichimoku.local`. Made from the name when the admin creates them.

Login screen (shown when signed out, every route behind it):

1. "Who are you?" dropdown with the active names (read from a view that exposes only `id, display_name`).
2. Password field, Sign in. The app looks up the hidden email for that id and calls `signInWithPassword`.
3. The session is remembered (refresh token), so people log in once per device, not daily. "Sign out" in Settings.

**No sign-up anywhere**: turn off "Allow new users to sign up" in Supabase Auth settings. Only the admin route creates users.
Supabase's own login rate limit stops password guessing.

The admin password was written in chat; it should **not** go in the repo. Seed the admin once (dashboard or a
one-off script with the password typed in), then change it from the app.

## 3. Roles

`profiles.role` is `admin` or `member`. Everyone gets the same app. The admin additionally gets **Settings > People**:

- Add person: name + password (+ optional "copy my watchlist to them").
- Reset someone's password, rename, deactivate (deactivated names leave the dropdown; data is kept).
- **View as**: open any person's Watchlist / Portfolio / Paper / Alerts read-only. RLS lets the admin read every row,
  so the admin never needs to know or reuse anyone's password. (Editing someone else's data is left out on purpose.)

Admin routes: `POST /api/admin/users`, `PATCH /api/admin/users/:id`, on the Worker. The Worker checks the caller's
Supabase JWT and `role = 'admin'`, then uses the service key (Cloudflare secret `SUPABASE_SERVICE_ROLE_KEY`).

## 4. Database (Supabase, `public` schema, RLS on every table)

```
profiles          id uuid pk = auth.users.id, display_name text unique, role text, login_email text,
                  active bool, created_at
watchlist         user_id, instrument_key, symbol, name, added_at, added_price, note      pk (user_id, instrument_key)
trades            id, user_id, book ('real' | 'paper'), instrument_key, symbol, name, exchange,
                  side ('buy' | 'sell'), qty int > 0, price numeric > 0, price_source ('live' | 'manual'),
                  traded_on date, charges numeric default 0, note, created_at
paper_plans       trade_id -> trades (the opening buy), target, stop, thesis text        optional, paper only
alert_prefs       user_id pk, prefs jsonb (today's AlertPrefs + new switches below)
push_subs         id, user_id, endpoint unique, p256dh, auth, user_agent, created_at, last_ok_at
alert_state       user_id, instrument_key, peak_score, level, armed bool, updated_at     pk (user_id, instrument_key)
notifications     id, user_id, dedupe_key, kind, severity, instrument_key, title, body, created_at, read_at
                  unique (user_id, dedupe_key)
```

Policies: a person reads and writes rows where `user_id = auth.uid()`; `is_admin()` (security definer) may read all.
`alert_state` and `notifications` are written only by the job (service key); people may mark `read_at`.
A trigger refuses a sell larger than the open quantity of that stock in that book.

### One `trades` table for both real and paper

Real investments and paper trades are the same thing: dated buys and sells of a stock. Keeping them in one table with
a `book` column means one holdings calculation, one P&L screen, and one alert engine; the Paper tab is just the
`paper` book with an optional target/stop. Moving a paper idea to real later is one click (copy with `book = 'real'`).

## 5. Portfolio (the sheet, inside the app)

Matches the "Active Portfolio" and "Transactions" tabs of the sheet.

**Add transaction**: search stock (the existing instrument search, so NSE symbol or BSE code is filled
automatically: no "Stock List" tab needed), Buy/Sell, quantity, price (pre-filled with the live price, editable), date
(today by default). Trade value = qty x price, shown as you type. Selling part or all of a holding both work.

**Holdings** (computed in `core/holdings.ts`, pure and tested, used by the app and the alerts job):

- Average-cost method, as the sheet uses ("Booked on sells (average cost)"). Each buy raises qty and cost; each sell books
  `(sell price - avg cost) x qty` as realized P&L and lowers cost at avg cost. A fully sold stock moves to **Exited**
  with its realized P&L; buying it again starts a new holding.
- Per holding: Qty, Invested, Avg, Live price, Day %, Day P&L, Current value, Unrealized P&L and %, Realized P&L,
  plus what the sheet cannot show: **Ichimoku score now, stage, trend health** (section 7) and the suggested stop
  from `check_position`.
- Summary cards: Capital invested (peak money put in), Current value, Absolute return, Today's change, Unrealized,
  Realized, Cash from sales, XIRR, Investing since.

**Import**: paste rows copied from the sheet's Transactions tab (Date, Stock Name, Action, Quantity, Price). Names are
matched to symbols with the search; unmatched rows are listed for a manual pick before anything is saved.
Export to CSV stays.

## 6. Paper trades (simplified) and Lab removal

**Lab** is removed: `Lab.tsx`, its route and nav item. The backtest code in `core` stays (it feeds the evidence gate and plans).

**Paper** becomes the portfolio screen on the `paper` book:

- "New paper trade": search stock, Buy or Sell, quantity, price = **Live** (fetched) or **Manual**, optional target and
  stop (pre-filled from the stock's plan when it has one). Save. That's it: no trigger fills, ceilings, expiry legs.
- Open trades show entry, live price, P&L, distance to target/stop, score and trend health. Close = a sell at live or manual price, partial allowed.
- The old simulated trades in localStorage are offered for import once (open ones as a buy at their fill price).

## 7. Alerts that follow each person's stocks

### Whose stocks

For each person: **My stocks** = watchlist ∪ open real holdings ∪ open paper trades. Market-wide momentum alerts are
a separate opt-in. The job reads everyone's stocks in one query, so the number of quotes fetched does not grow with
the number of people (the shared `/api/market/quotes/all` feed already covers the scan universe).

### Trend health per stock

A small state machine per (person, stock) in `alert_state`, computed by a new pure `core/health.ts`:

| Level | Condition (live score is whole points 0-7; `score_points` keeps the half point) |
|---|---|
| **Strong** | score >= 6, price above cloud and Kijun |
| **OK** | score 5, or above cloud but below Kijun |
| **Weakening** | score fell 2+ points from its peak since entry/star, or score <= 4, or close below Kijun |
| **Exit signal** | close below the cloud, or confirmed bearish Tenkan/Kijun cross, or a paper/real stop hit |

`peak_score` is the best score seen since the stock was added/bought (so a stock bought at 7 that slides to 5 warns,
while one bought at 5 that stays 5 does not).

### What fires

| Kind | For | When |
|---|---|---|
| Momentum starting | opted-in people | existing `momentumStart` (cloud breakout or score +2 to 4+, volume confirmed), max 5/run |
| Turning strong | my stocks | level moves up to Strong (e.g. a watchlist stock becomes a buy setup) |
| **Weakening** | my stocks | level drops to Weakening: "INFY: score 7 to 5, closed below Kijun. Tighten your stop." |
| **Exit signal** | holdings + paper (and watchlist, softer wording) | level drops to Exit: "TRIDENT is below the cloud: trend is bearish. Consider closing." Includes P&L and the suggested stop |
| Target / stop | paper trades with a plan, real holdings with a stop set | price crosses target or stop |
| Big day move | my stocks | existing day-move levels (3/5/8%) |

Rules that keep it trustworthy:

- **Fire on changes, not states.** Each alert is a transition of `alert_state.level`; `notifications.dedupe_key`
  (e.g. `health:INFY:weakening:2026-12-10`) makes a repeat impossible.
- **Hysteresis.** After Weakening, "Strong" again needs score >= 6 on a close, so a stock wobbling around a line does not ping every 10 minutes.
- **Intraday vs close.** Weakening may fire intraday (heads-up, on live score). Exit signal on cloud/Kijun needs a
  **close** (evaluated in the end-of-day step), except a stop hit, which fires live.
- **Severity order and caps.** Exit > Weakening > Target/Stop > Turning strong > Momentum > Day move; max 5 pushes per
  person per run, the rest go into one summary and the in-app inbox.

### Delivery

- **Web push** (already built: VAPID, service worker, every-10-min job), now keyed by person in `push_subs`, so it
  works on every device a person signs in on.
- **In-app inbox**: the bell lists `notifications` (unread count, mark read), so nothing is lost when push is off.
- Optional later: Telegram bot message per person (more reliable than web push on iPhones, which only push to an installed home-screen app).

The job (`packages/pipeline/src/alerts.ts`) changes its input from sync-code blobs to Supabase: read people,
my-stocks, prefs, alert_state, push_subs (service key); compute; write notifications + new state; send pushes; delete
dead subscriptions. Running every 10 minutes during market hours also keeps the free Supabase project from pausing.

## 8. Build order

1. **Supabase schema + RLS + admin seed**, Auth sign-up off. Worker admin routes. Secrets: `SUPABASE_URL`,
   `SUPABASE_ANON_KEY` (web, Vite env), `SUPABASE_SERVICE_ROLE_KEY` (Cloudflare + GitHub).
2. **Login screen + Settings > People** (add, reset, deactivate, view as). Remove Lab.
3. **Watchlist to Supabase** (+ one-time import from localStorage / sync code).
4. **Transactions + Portfolio** (`core/holdings.ts` with tests against the sheet's own numbers, e.g. Jio bought
   12 @ 1,350.30 and sold 12 @ 1,395 books +536.40), paste import from the sheet.
5. **Simplified Paper** on the same table.
6. **Trend health + personal alerts** (`core/health.ts`, job rewrite, inbox).

Each step ships on its own; the site keeps working between steps.

## 9. Open points for the owner

- Member display names exactly as they should appear: "Aveek Agarwal", "Tanay Saraf".
- Should members see each other's names in the dropdown? (Planned: yes, names only.)
- Should "View as" stay read-only? (Planned: yes.)
