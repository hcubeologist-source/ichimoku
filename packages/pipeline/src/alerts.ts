/**
 * Push alert job: runs on a schedule in GitHub Actions during NSE hours (and once after the daily snapshot), so
 * alerts reach phones and desktops with the browser closed. Same rules as the in-tab alerts (`@ichimoku/core`
 * priceAlerts / setupAlerts) and the same ids, which are also the notification tags, so a person with the app open
 * sees one notification per event, not two.
 * Upstox cost per run: one market-status call and one OHLC call per 500 instruments (usually one).
 */
import {
  DEFAULT_ALERTS, isFund, mergeTick, priceAlerts, setupAlerts, stubRow, toBoardRow, withPrevClose,
  type AlertPrefs, type NewAlert, type Quote, type SnapshotRow, type WatchMeta,
} from '@ichimoku/core';
import type { PushMessage, PushResult, PushSubscriptionJSON } from '@ichimoku/core/webpush';

export interface Subscriber {
  id: string;
  subscription: PushSubscriptionJSON;
  fired: Record<string, number>;
  verdicts: Record<string, string> | null;
  verdictDate: string;
  state: { watchlist?: string[]; watchMeta?: Record<string, WatchMeta>; alertPrefs?: Partial<AlertPrefs> } | null;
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
  subscribers: () => Promise<Subscriber[]>;
  snapshot: () => Promise<Snapshot>;
  marketOpen: () => Promise<boolean>;
  ohlc: (keys: string[]) => Promise<RawQuote[]>;
  send: (sub: PushSubscriptionJSON, msg: PushMessage) => Promise<PushResult>;
  report: (r: { updates: { id: string; fired: Record<string, number>; verdicts?: Record<string, string> | null; verdictDate?: string }[]; remove: string[] }) => Promise<void>;
  now: () => number;
  log: (s: string) => void;
  /** Skip price rules (the post-snapshot run only checks buy-setup changes). */
  setupsOnly?: boolean;
}

/** Most notifications one person gets from one run; the rest are folded into a summary. */
export const MAX_PER_RUN = 5;

export async function runAlerts(d: AlertDeps): Promise<{ sent: number; subscribers: number; removed: number }> {
  const subs = await d.subscribers();
  if (!subs.length) {
    d.log('push: no subscribers');
    return { sent: 0, subscribers: 0, removed: 0 };
  }
  const snap = await d.snapshot();
  const now = d.now();
  const byKey = new Map(snap.rows.map((r) => [r.key, r]));
  const date = snap.rows[0]?.date ?? '';
  const verdicts = Object.fromEntries((snap.plans ?? []).map((p) => [p.key, p.verdict]));

  // Live prices only while the exchange is actually trading: a holiday or pre-open quote is the last session's move.
  const open = d.setupsOnly ? false : await d.marketOpen();
  const quotes = new Map<string, Quote>();
  if (open) {
    const cands = snap.rows.filter((r) => r.liq !== 'POOR' && !isFund(r));
    const keys = [...new Set([...subs.flatMap((s) => s.state?.watchlist ?? []), ...cands.map((r) => r.key)])];
    for (let i = 0; i < keys.length; i += 500) {
      for (const q of await d.ohlc(keys.slice(i, i + 500))) {
        const t = mergeTick(undefined, { key: q.key, ltp: q.ltp, prevClose: q.prevClose ?? undefined, open: q.live?.open, high: q.live?.high, low: q.live?.low, volume: q.live?.volume, ts: now }, now);
        if (t) quotes.set(q.key, withPrevClose(t, byKey.get(q.key)));
      }
    }
  }
  // Momentum starts are looked for across every liquid stock (about 3 quote calls of 500 keys), not a top-120 list.
  const universe = open ? snap.rows.filter((r) => r.liq !== 'POOR' && !isFund(r)).map((r) => toBoardRow(r, quotes.get(r.key), undefined)) : [];
  d.log(`push: ${subs.length} subscriber(s), market ${open ? 'open' : 'closed'}, ${quotes.size} quotes`);

  const updates: Parameters<AlertDeps['report']>[0]['updates'] = [];
  const remove: string[] = [];
  let sent = 0;
  for (const s of subs) {
    const prefs = { ...DEFAULT_ALERTS, ...(s.state?.alertPrefs ?? {}) };
    const watchlist = s.state?.watchlist ?? [];
    const meta = s.state?.watchMeta ?? {};
    const watch = open ? watchlist.map((k) => toBoardRow(byKey.get(k) ?? stubRow(k, meta[k], quotes.get(k)), quotes.get(k), meta[k])) : [];
    const list: NewAlert[] = open ? priceAlerts(watch, universe, prefs, now) : [];
    const newDay = !!date && s.verdictDate !== date && !!snap.plans;
    if (newDay && prefs.setups) list.push(...setupAlerts(snap.plans!, verdicts, s.verdicts, watchlist, date));
    const fresh = list.filter((a) => !s.fired[a.id]);
    const fired = { ...s.fired };
    for (const a of fresh) fired[a.id] = now;
    for (const [k, t] of Object.entries(fired)) if (t < now - 10 * 86_400_000) delete fired[k];

    let gone = false;
    const shown = fresh.slice(0, MAX_PER_RUN);
    const msgs: PushMessage[] = shown.map((a) => ({ title: a.title, body: a.text, tag: a.id, url: `/stock/${encodeURIComponent(a.key)}` }));
    if (fresh.length > MAX_PER_RUN) {
      const rest = fresh.slice(MAX_PER_RUN);
      msgs.push({ title: `${rest.length} more alert${rest.length === 1 ? '' : 's'}`, body: rest.map((a) => a.title).join(' · ').slice(0, 300), tag: `more:${now}`, url: '/' });
    }
    for (const m of msgs) {
      const r = await d.send(s.subscription, m);
      if (r.ok) sent++;
      else if (r.gone) {
        gone = true;
        break;
      } else d.log(`push: send failed ${r.status} for ${s.id.slice(0, 8)}`);
    }
    if (gone) remove.push(s.id);
    else if (fresh.length || newDay) updates.push({ id: s.id, fired, ...(newDay ? { verdicts, verdictDate: date } : {}) });
  }
  if (updates.length || remove.length) await d.report({ updates, remove });
  d.log(`push: sent ${sent}, removed ${remove.length} dead subscription(s)`);
  return { sent, subscribers: subs.length, removed: remove.length };
}
