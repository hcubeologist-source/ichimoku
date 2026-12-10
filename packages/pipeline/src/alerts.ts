/**
 * Push alert job: runs on a schedule in GitHub Actions during NSE hours (and once after the daily snapshot), so
 * alerts reach phones and desktops with the browser closed.
 *
 * Per person (accounts in Supabase): "my stocks" = watchlist + open real holdings + open paper positions. For each,
 * trend-health alerts from `@ichimoku/core` personalAlerts (stored health level per stock, so an alert fires on a
 * change of level, never twice), big day moves on my stocks and market-wide momentum starts (priceAlerts), and
 * high-risk news on my stocks after the snapshot. Every alert goes to the person's notification inbox; the unique
 * (user_id, dedupe_key) makes the insert the dedupe, and only rows actually inserted are pushed. Alert id = dedupe
 * key = notification tag, the same ids the in-tab alerts use, so one event shows one notification.
 *
 * Upstox cost per run: one market-status call and one OHLC call per 500 instruments (about 3).
 */
import {
  DEFAULT_ALERTS, actionFor, byImportance, healthOf, holdingsOf, isFund, istDate, mergeTick, personalAlerts, priceAlerts, relevanceOf, stubRow,
  toBoardRow, valueHoldings, withPrevClose,
  type AlertPrefs, type AlertSeverity, type BoardRow, type HealthLevel, type HealthState, type MyStock, type NewAlert, type PersonalAlert,
  type Quote, type SnapshotRow, type Txn, type ValuedPosition, type WatchMeta,
} from '@ichimoku/core';
import type { PushMessage, PushResult, PushSubscriptionJSON } from '@ichimoku/core/webpush';
import { inList, type Supabase } from './supabase';

// ---- rows as stored in Supabase (supabase/migrations/20261210120000_accounts.sql) -----------------------------

export interface ProfileRow { id: string; active: boolean }
export interface WatchRow { user_id: string; instrument_key: string; symbol: string; name: string | null; added_at: string; added_price: number | string | null }
export interface TradeRow {
  id: string; user_id: string; book: 'real' | 'paper'; instrument_key: string | null; symbol: string; name: string | null; side: 'buy' | 'sell';
  qty: number | string; price: number | string; traded_on: string; charges: number | string | null; target: number | string | null; stop: number | string | null; created_at: string;
}
export interface PrefsRow { user_id: string; prefs: Partial<AlertPrefs> | null }
export interface SubRow { id: string; user_id: string; endpoint: string; p256dh: string; auth: string }
export interface StateRow { user_id: string; instrument_key: string; level: string; peak_score: number | string | null; last_score?: number | string | null }
export interface NotificationRow {
  user_id: string; dedupe_key: string; kind: string; severity: AlertSeverity; relevance: number; instrument_key: string; symbol: string; title: string; body: string; action: string;
}

export interface Accounts {
  profiles: ProfileRow[];
  watchlist: WatchRow[];
  trades: TradeRow[];
  prefs: PrefsRow[];
  subs: SubRow[];
  states: StateRow[];
}

interface Plan {
  key: string;
  sym: string;
  verdict: string;
  gates: { id: string; status: string; reason: string }[];
}
export interface Snapshot {
  rows: SnapshotRow[];
  plans?: Plan[];
}
export interface RawQuote {
  key: string;
  ltp: number;
  prevClose: number | null;
  live: { open: number; high: number; low: number; volume: number } | null;
}

export interface AlertDeps {
  accounts: () => Promise<Accounts>;
  snapshot: () => Promise<Snapshot>;
  marketOpen: () => Promise<boolean>;
  ohlc: (keys: string[]) => Promise<RawQuote[]>;
  send: (sub: PushSubscriptionJSON, msg: PushMessage) => Promise<PushResult>;
  /** Insert into the inbox, ignoring rows already there; returns the rows actually inserted. */
  notify: (rows: NotificationRow[]) => Promise<{ user_id: string; dedupe_key: string }[]>;
  saveStates: (rows: (StateRow & { last_score: number | null; updated_at: string })[]) => Promise<void>;
  subsOk: (ids: string[], at: string) => Promise<void>;
  removeSubs: (ids: string[]) => Promise<void>;
  now: () => number;
  log: (s: string) => void;
  /** Post-snapshot run: no live prices; trend health on the new closes (and news on my stocks). */
  setupsOnly?: boolean;
}

/** Store functions backed by the Supabase REST API (secret key: reads and writes every person's rows). */
export function supabaseStore(db: Supabase): Pick<AlertDeps, 'accounts' | 'notify' | 'saveStates' | 'subsOk' | 'removeSubs'> {
  return {
    accounts: async () => {
      const [profiles, watchlist, trades, prefs, subs, states] = await Promise.all([
        db.selectAll<ProfileRow>('profiles', 'id,active', 'id', { active: 'is.true' }),
        db.selectAll<WatchRow>('watchlist', 'user_id,instrument_key,symbol,name,added_at,added_price', 'user_id,instrument_key'),
        db.selectAll<TradeRow>('trades', 'id,user_id,book,instrument_key,symbol,name,side,qty,price,traded_on,charges,target,stop,created_at', 'id'),
        db.selectAll<PrefsRow>('alert_prefs', 'user_id,prefs', 'user_id'),
        db.selectAll<SubRow>('push_subs', 'id,user_id,endpoint,p256dh,auth', 'id'),
        db.selectAll<StateRow>('alert_state', 'user_id,instrument_key,level,peak_score,last_score', 'user_id,instrument_key'),
      ]);
      return { profiles, watchlist, trades, prefs, subs, states };
    },
    notify: (rows) => db.insertNew('notifications', rows, 'user_id,dedupe_key', 'user_id,dedupe_key'),
    saveStates: (rows) => db.upsert('alert_state', rows, 'user_id,instrument_key'),
    subsOk: (ids, at) => db.update('push_subs', { id: inList(ids) }, { last_ok_at: at }),
    removeSubs: (ids) => db.remove('push_subs', { id: inList(ids) }),
  };
}

/** Most notifications one person gets from one run; the rest are folded into a summary. */
export const MAX_PER_RUN = 5;
const LEVELS = new Set<HealthLevel>(['STRONG', 'OK', 'WEAK', 'EXIT']);
const num = (v: number | string | null | undefined): number | null => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

// ---- pure planning ---------------------------------------------------------------------------------------------

export interface Market {
  byKey: Map<string, SnapshotRow>;
  quotes: Map<string, Quote>;
  plans: Plan[];
  /** Snapshot date (last close). */
  date: string;
  /** Market-wide momentum starts (priceAlerts with no watchlist), computed once for everyone. */
  momentum: { alert: NewAlert; b: BoardRow }[];
  /** Live session (prices may be used for day moves). */
  open: boolean;
}

export interface Person {
  id: string;
  watchlist: WatchRow[];
  trades: TradeRow[];
  prefs: AlertPrefs;
  states: Map<string, HealthState>;
  subs: SubRow[];
}

/** One person's rows, grouped. */
export function peopleOf(a: Accounts): Person[] {
  const by = <T extends { user_id: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) m.set(r.user_id, [...(m.get(r.user_id) ?? []), r]);
    return m;
  };
  const watch = by(a.watchlist);
  const trades = by(a.trades);
  const prefs = new Map(a.prefs.map((p) => [p.user_id, p.prefs ?? {}]));
  const subs = by(a.subs);
  const states = by(a.states);
  return a.profiles.filter((p) => p.active).map((p) => ({
    id: p.id,
    watchlist: watch.get(p.id) ?? [],
    trades: trades.get(p.id) ?? [],
    prefs: { ...DEFAULT_ALERTS, ...(prefs.get(p.id) ?? {}) },
    states: new Map((states.get(p.id) ?? []).filter((s) => LEVELS.has(s.level as HealthLevel)).map((s) => [s.instrument_key, { level: s.level as HealthLevel, peak: num(s.peak_score) }])),
    subs: subs.get(p.id) ?? [],
  }));
}

export const toTxn = (t: TradeRow): Txn => ({
  id: t.id, book: t.book, key: t.instrument_key, symbol: t.symbol, name: t.name, side: t.side, qty: Number(t.qty), price: Number(t.price),
  date: String(t.traded_on).slice(0, 10), charges: num(t.charges), target: num(t.target), stop: num(t.stop), createdAt: t.created_at,
});

/** Watchlist + open real holdings + open paper positions, one entry per instrument, with live board rows. */
export function myStocks(p: Person, m: Market, now: number): MyStock[] {
  const meta = new Map<string, WatchMeta>();
  for (const w of p.watchlist) meta.set(w.instrument_key, { at: Date.parse(w.added_at) || now, price: num(w.added_price), sym: w.symbol, name: w.name ?? undefined });
  const positions = holdingsOf(p.trades.map(toTxn), istDate(now)).filter((h) => h.status === 'OPEN' && h.key);
  for (const h of positions) if (!meta.has(h.key!)) meta.set(h.key!, { at: now, price: h.avg, sym: h.symbol, name: h.name });
  const boards = new Map<string, BoardRow>();
  for (const [k, wm] of meta) {
    const q = m.quotes.get(k);
    boards.set(k, toBoardRow(m.byKey.get(k) ?? stubRow(k, wm, q), q, undefined));
  }
  const price = (h: { key: string | null }) => {
    const b = h.key ? boards.get(h.key) : undefined;
    return b && b.ltp > 0 ? { ltp: b.ltp, prevClose: b.quote?.prevClose ?? (b.row.prevClose || null) } : null;
  };
  const valued = new Map<string, ValuedPosition>();
  for (const book of ['real', 'paper'] as const) for (const v of valueHoldings(positions.filter((h) => h.book === book), price)) valued.set(`${book}:${v.key}`, v);
  const watched = new Set(p.watchlist.map((w) => w.instrument_key));
  return [...boards].map(([k, b]) => ({ b, real: valued.get(`real:${k}`), paper: valued.get(`paper:${k}`), watched: watched.has(k) }));
}

const where = (s: MyStock) => (s.real?.status === 'OPEN' ? 'In your portfolio' : s.paper?.status === 'OPEN' ? 'Paper trade' : s.watched ? 'Watchlist' : 'Market');

function fromCore(a: NewAlert, kind: 'day' | 'momentum', s: MyStock): PersonalAlert {
  const h = healthOf(s.b);
  return {
    id: a.id, key: a.key, sym: a.sym, kind, severity: 'info', relevance: relevanceOf(kind, s), title: a.title,
    text: kind === 'day' ? a.text.replace(/^Watchlist stock/, `${where(s)}:`) : a.text, action: actionFor(kind, s, h),
  };
}

/**
 * Everything one person should be told at this check, most important first, plus the health states to store.
 * Pure: the caller dedupes through the notification inbox.
 */
export function planPerson(p: Person, m: Market, now: number): { alerts: PersonalAlert[]; states: { key: string; state: HealthState; score: number }[] } {
  const mine = myStocks(p, m, now);
  const { alerts, states, health } = personalAlerts(mine, p.states, now);
  const out: PersonalAlert[] = [...alerts];
  const byKey = new Map(mine.map((s) => [s.b.row.key, s]));

  if (m.open) {
    const dayOnly = priceAlerts(mine.map((s) => s.b), [], { ...p.prefs, momentumOn: false }, now).filter((a) => a.kind === 'day');
    for (const a of dayOnly) out.push(fromCore(a, 'day', byKey.get(a.key)!));
    if (p.prefs.momentumOn) for (const { alert, b } of m.momentum) out.push(fromCore(alert, 'momentum', byKey.get(alert.key) ?? { b, watched: false }));
  }
  if (p.prefs.setups && m.date) {
    for (const plan of m.plans) {
      const s = byKey.get(plan.key);
      const news = s && plan.gates.find((g) => g.id === 'news' && g.status === 'FAIL');
      if (!s || !news) continue;
      const owned = s.real?.status === 'OPEN' || s.paper?.status === 'OPEN';
      out.push({
        id: `news:${plan.key}:${m.date}`, key: plan.key, sym: plan.sym, kind: 'weak', severity: 'warning', relevance: Math.max(0, relevanceOf('weak', s) - 5),
        title: `${plan.sym}: high-risk news`, text: `${where(s)}: ${news.reason}`,
        action: owned ? 'Read the news before the open; do not add, and keep your stop tight.' : 'Read the news before acting; no new entry until it is clear.',
      });
    }
  }
  out.sort(byImportance);

  const changed: { key: string; state: HealthState; score: number }[] = [];
  for (const [key, state] of states) {
    const h = health.get(key);
    if (!h) continue;
    const prev = p.states.get(key);
    if (!prev || prev.level !== state.level || prev.peak !== state.peak) changed.push({ key, state, score: h.score });
  }
  return { alerts: out, states: changed };
}

/** Kind stored in the inbox: news alerts reuse the 'weak' severity rules but keep their own kind. */
export const inboxKind = (a: PersonalAlert) => (a.id.startsWith('news:') ? 'news' : a.kind);

/** Push notifications for the alerts that are new, most important first: at most MAX_PER_RUN, then one summary. */
export function pushMessages(fresh: readonly PersonalAlert[], now: number): PushMessage[] {
  const sorted = [...fresh].sort(byImportance);
  const shown = sorted.slice(0, MAX_PER_RUN);
  const msgs: PushMessage[] = shown.map((a) => ({
    title: a.title,
    body: `${a.text}\nNext step: ${a.action}`.slice(0, 1000),
    tag: a.id,
    url: `/stock/${encodeURIComponent(a.key)}`,
  }));
  if (sorted.length > MAX_PER_RUN) {
    const rest = sorted.slice(MAX_PER_RUN);
    msgs.push({ title: `${rest.length} more alert${rest.length === 1 ? '' : 's'}`, body: rest.map((a) => a.title).join(' · ').slice(0, 300), tag: `more:${now}`, url: '/' });
  }
  return msgs;
}

// ---- the run ---------------------------------------------------------------------------------------------------

export interface RunResult {
  people: number;
  notified: number;
  sent: number;
  removed: number;
}

export async function runAlerts(d: AlertDeps): Promise<RunResult> {
  const now = d.now();
  const nowIso = new Date(now).toISOString();
  // Live prices only while the exchange is actually trading: a holiday or pre-open quote is the last session's move.
  const open = d.setupsOnly ? false : await d.marketOpen();
  if (!d.setupsOnly && !open) {
    d.log('push: market closed, nothing to check');
    return { people: 0, notified: 0, sent: 0, removed: 0 };
  }
  const people = peopleOf(await d.accounts());
  if (!people.length) {
    d.log('push: no active accounts');
    return { people: 0, notified: 0, sent: 0, removed: 0 };
  }
  const snap = await d.snapshot();
  const byKey = new Map(snap.rows.map((r) => [r.key, r]));
  const quotes = new Map<string, Quote>();
  const liquid = snap.rows.filter((r) => r.liq !== 'POOR' && !isFund(r));
  if (open) {
    const mine = people.flatMap((p) => [...p.watchlist.map((w) => w.instrument_key), ...p.trades.map((t) => t.instrument_key ?? '')]).filter(Boolean);
    const keys = [...new Set([...mine, ...liquid.map((r) => r.key)])];
    for (let i = 0; i < keys.length; i += 500) {
      for (const q of await d.ohlc(keys.slice(i, i + 500))) {
        const t = mergeTick(undefined, { key: q.key, ltp: q.ltp, prevClose: q.prevClose ?? undefined, open: q.live?.open, high: q.live?.high, low: q.live?.low, volume: q.live?.volume, ts: now }, now);
        if (t) quotes.set(q.key, withPrevClose(t, byKey.get(q.key)));
      }
    }
  }
  // Momentum starts are looked for across every liquid stock, not a top-N list.
  const universe = open ? liquid.map((r) => toBoardRow(r, quotes.get(r.key), undefined)) : [];
  const ub = new Map(universe.map((b) => [b.row.key, b]));
  const momentum = open ? priceAlerts([], universe, { ...DEFAULT_ALERTS, momentumOn: true }, now).map((alert) => ({ alert, b: ub.get(alert.key)! })) : [];
  const market: Market = { byKey, quotes, plans: snap.plans ?? [], date: snap.rows[0]?.date ?? '', momentum, open };
  d.log(`push: ${people.length} account(s), ${d.setupsOnly ? 'after the snapshot' : 'market open'}, ${quotes.size} quotes`);

  let sent = 0;
  let notified = 0;
  const removed: string[] = [];
  const ok = new Set<string>();
  for (const p of people) {
    const { alerts, states } = planPerson(p, market, now);
    if (states.length)
      await d.saveStates(states.map((s) => ({ user_id: p.id, instrument_key: s.key, level: s.state.level, peak_score: s.state.peak, last_score: s.score, updated_at: nowIso })));
    if (!alerts.length) continue;
    const inserted = await d.notify(alerts.map((a) => ({
      user_id: p.id, dedupe_key: a.id, kind: inboxKind(a), severity: a.severity, relevance: a.relevance, instrument_key: a.key, symbol: a.sym, title: a.title, body: a.text, action: a.action,
    })));
    const isNew = new Set(inserted.filter((r) => r.user_id === p.id).map((r) => r.dedupe_key));
    const fresh = alerts.filter((a) => isNew.has(a.id));
    notified += fresh.length;
    if (!fresh.length || !p.subs.length) continue;
    const msgs = pushMessages(fresh, now);
    for (const s of p.subs) {
      const sub: PushSubscriptionJSON = { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } };
      for (const msg of msgs) {
        let r: PushResult;
        try {
          r = await d.send(sub, msg);
        } catch (e) {
          d.log(`push: send error for ${s.id.slice(0, 8)}: ${(e as Error).message}`);
          break;
        }
        if (r.ok) {
          sent++;
          ok.add(s.id);
        } else if (r.gone) {
          removed.push(s.id);
          ok.delete(s.id);
          break;
        } else d.log(`push: send failed ${r.status} for ${s.id.slice(0, 8)}`);
      }
    }
  }
  if (ok.size) await d.subsOk([...ok], nowIso);
  if (removed.length) await d.removeSubs(removed);
  d.log(`push: ${notified} new alert(s), sent ${sent}, removed ${removed.length} dead subscription(s)`);
  return { people: people.length, notified, sent, removed: removed.length };
}
