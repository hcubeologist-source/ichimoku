import { describe, expect, it } from 'vitest';
import { DEFAULT_ALERTS, toBoardRow, type PersonalAlert, type SnapshotRow } from '@ichimoku/core';
import type { PushMessage, PushResult } from '@ichimoku/core/webpush';
import {
  MAX_PER_RUN, planPerson, pushMessages, runAlerts, supabaseStore,
  type AlertDeps, type Market, type Person, type RawQuote, type Snapshot, type TradeRow,
} from '../src/alerts';
import { authHeaders, Supabase } from '../src/supabase';

const NOW = Date.UTC(2026, 11, 9, 6, 0); // 11:30 IST, 2026-12-09
const U1 = '11111111-1111-1111-1111-111111111111';
const U2 = '22222222-2222-2222-2222-222222222222';
const U3 = '33333333-3333-3333-3333-333333333333';

const row = (sym: string, o: Partial<SnapshotRow> = {}): SnapshotRow => ({
  key: `NSE_EQ|${sym}`, sym, name: sym, ex: 'NSE', close: 100, date: '2026-12-08', prevClose: 99, score: 6, band: 'STRONG_BULLISH', conf: 1,
  cloud: 'ABOVE', kijunPct: 1, atrPct: 2, rvol: 1.3, turnoverCr: 10, liq: 'GOOD', age: 4, moveSince: 10, pos52: 80, rank: 70, ...o,
});
const watch = (user: string, sym: string) => ({ user_id: user, instrument_key: `NSE_EQ|${sym}`, symbol: sym, name: sym, added_at: '2026-12-01T05:00:00Z', added_price: 95 });
const trade = (user: string, sym: string, o: Partial<TradeRow> = {}): TradeRow => ({
  id: `t-${user}-${sym}-${o.side ?? 'buy'}`, user_id: user, book: 'real', instrument_key: `NSE_EQ|${sym}`, symbol: sym, name: sym, side: 'buy',
  qty: '10', price: '90', traded_on: '2026-11-20', charges: '0', target: null, stop: null, created_at: '2026-11-20T05:00:00Z', ...o,
});
const sub = (user: string, n = 1) => ({ id: `${user.slice(0, 8)}-sub-${n}`, user_id: user, endpoint: `https://push.example/${user}/${n}`, p256dh: 'p', auth: 'a', last_ok_at: null as string | null });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tables = Record<string, any[]>;

/** In-memory PostgREST: just the calls the alerts job makes. */
function fakeSupabase(tables: Tables) {
  const calls: { method: string; table: string; headers: Record<string, string>; params: URLSearchParams }[] = [];
  const idsOf = (v: string | null) => (v ? v.replace(/^in\.\(|\)$/g, '').split(',').map((s) => s.replace(/"/g, '')) : []);
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const table = url.pathname.replace('/rest/v1/', '');
    const method = init?.method ?? 'GET';
    const headers = init?.headers as Record<string, string>;
    calls.push({ method, table, headers, params: url.searchParams });
    const t = (tables[table] ??= []);
    const json = (v: unknown, status = 200) => new Response(v == null ? null : JSON.stringify(v), { status });
    if (method === 'GET') {
      let rows = [...t];
      if (url.searchParams.get('active') === 'is.true') rows = rows.filter((r) => r.active === true);
      const off = Number(url.searchParams.get('offset') ?? 0);
      return json(rows.slice(off, off + Number(url.searchParams.get('limit') ?? 1000)));
    }
    if (method === 'POST') {
      const cols = (url.searchParams.get('on_conflict') ?? '').split(',');
      const same = (a: Record<string, unknown>, b: Record<string, unknown>) => cols.every((c) => a[c] === b[c]);
      const merge = /merge-duplicates/.test(headers.prefer ?? '');
      const inserted: Record<string, unknown>[] = [];
      for (const r of JSON.parse(String(init!.body)) as Record<string, unknown>[]) {
        const i = t.findIndex((x) => same(x, r));
        if (i < 0) {
          t.push({ ...r });
          inserted.push(r);
        } else if (merge) t[i] = { ...t[i], ...r };
      }
      if (!/return=representation/.test(headers.prefer ?? '')) return json(null, 201);
      const sel = (url.searchParams.get('select') ?? '').split(',');
      return json(inserted.map((r) => Object.fromEntries(sel.map((c) => [c, r[c]]))), 201);
    }
    const ids = idsOf(url.searchParams.get('id'));
    if (method === 'PATCH') {
      for (const r of t) if (ids.includes(String(r.id))) Object.assign(r, JSON.parse(String(init!.body)));
      return json(null, 204);
    }
    if (method === 'DELETE') {
      tables[table] = t.filter((r) => !ids.includes(String(r.id)));
      return json(null, 204);
    }
    return json({ message: 'unsupported' }, 400);
  }) as typeof fetch;
  return { fetch: f, calls };
}

function setup(o: { tables?: Partial<Tables>; rows?: SnapshotRow[]; quotes?: RawQuote[]; open?: boolean; send?: (s: { endpoint: string }, m: PushMessage) => PushResult; setupsOnly?: boolean; plans?: Snapshot['plans'] } = {}) {
  const tables: Tables = {
    profiles: [{ id: U1, active: true }, { id: U2, active: true }, { id: U3, active: false }],
    watchlist: [watch(U1, 'W')],
    trades: [],
    alert_prefs: [],
    push_subs: [sub(U1)],
    alert_state: [],
    notifications: [],
    ...o.tables,
  } as Tables;
  const fake = fakeSupabase(tables);
  const sent: { endpoint: string; msg: PushMessage }[] = [];
  let ohlcCalls = 0;
  let statusCalls = 0;
  const d: AlertDeps = {
    ...supabaseStore(new Supabase({ url: 'https://example.supabase.co', key: 'sb_secret_test', fetch: fake.fetch })),
    snapshot: async () => ({ rows: o.rows ?? [row('W')], plans: o.plans }),
    marketOpen: async () => (statusCalls++, o.open ?? true),
    ohlc: async (keys) => (ohlcCalls++, (o.quotes ?? []).filter((q) => keys.includes(q.key))),
    send: async (s, msg) => (sent.push({ endpoint: s.endpoint, msg }), o.send ? o.send(s, msg) : { ok: true }),
    now: () => NOW,
    log: () => {},
    setupsOnly: o.setupsOnly,
  };
  return { d, tables, sent, calls: fake.calls, ohlcCalls: () => ohlcCalls, statusCalls: () => statusCalls };
}
const q = (sym: string, ltp: number, prevClose = 100): RawQuote => ({ key: `NSE_EQ|${sym}`, ltp, prevClose, live: null });

describe('push alert job (Supabase accounts)', () => {
  it('stores a big day move in the inbox and pushes it with the next step, tag and link', async () => {
    const t = setup({ quotes: [q('W', 104)] });
    const r = await runAlerts(t.d);
    expect(r).toMatchObject({ people: 2, notified: 1, sent: 1, removed: 0 });
    expect(t.tables.notifications).toEqual([expect.objectContaining({ user_id: U1, dedupe_key: 'day:NSE_EQ|W:2026-12-09:+3', kind: 'day', severity: 'info', instrument_key: 'NSE_EQ|W', symbol: 'W' })]);
    const m = t.sent[0]!.msg;
    expect(m).toMatchObject({ title: 'W +4.0% today', tag: 'day:NSE_EQ|W:2026-12-09:+3', url: '/stock/NSE_EQ%7CW' });
    expect(m.body).toMatch(/^Watchlist: up more than 3% at ₹104\.00\.\nNext step: /);
    expect(t.tables.push_subs![0]!.last_ok_at).toBe(new Date(NOW).toISOString());
  });

  it('does not push an alert already in the inbox', async () => {
    const t = setup({ quotes: [q('W', 104)] });
    await runAlerts(t.d);
    const again = await runAlerts(t.d);
    expect(again).toMatchObject({ notified: 0, sent: 0 });
    expect(t.sent).toHaveLength(1);
    expect(t.tables.notifications).toHaveLength(1);
  });

  it('sends only to the owner of the stock, on every device, and skips inactive accounts', async () => {
    const t = setup({
      quotes: [q('W', 104), q('X', 95)],
      rows: [row('W'), row('X')],
      tables: { watchlist: [watch(U1, 'W'), watch(U2, 'X'), watch(U3, 'W')], push_subs: [sub(U1), sub(U1, 2), sub(U2), sub(U3)] },
    });
    await runAlerts(t.d);
    expect(t.sent.map((s) => [s.endpoint, s.msg.tag])).toEqual([
      [`https://push.example/${U1}/1`, 'day:NSE_EQ|W:2026-12-09:+3'],
      [`https://push.example/${U1}/2`, 'day:NSE_EQ|W:2026-12-09:+3'],
      [`https://push.example/${U2}/1`, 'day:NSE_EQ|X:2026-12-09:-5'],
    ]);
    expect(t.tables.notifications!.map((n) => n.user_id)).toEqual([U1, U2]);
  });

  it('includes open real and paper positions, not exited ones', async () => {
    const t = setup({
      rows: [row('W'), row('R'), row('P'), row('E')],
      quotes: [q('W', 100), q('R', 104), q('P', 104), q('E', 104)],
      tables: { trades: [trade(U1, 'R'), trade(U1, 'P', { book: 'paper' }), trade(U1, 'E'), trade(U1, 'E', { side: 'sell', traded_on: '2026-11-25' })] },
    });
    await runAlerts(t.d);
    const tags = t.sent.map((s) => s.msg.tag).sort();
    expect(tags).toEqual(['day:NSE_EQ|P:2026-12-09:+3', 'day:NSE_EQ|R:2026-12-09:+3']);
    expect(t.sent.find((s) => s.msg.tag.includes('|R'))!.msg.body).toMatch(/^In your portfolio:/);
    expect(t.sent.find((s) => s.msg.tag.includes('|P'))!.msg.body).toMatch(/^Paper trade:/);
  });

  it('reads no prices and no accounts when the market is closed', async () => {
    const t = setup({ open: false, quotes: [q('W', 110)] });
    expect(await runAlerts(t.d)).toEqual({ people: 0, notified: 0, sent: 0, removed: 0 });
    expect(t.ohlcCalls()).toBe(0);
    expect(t.calls).toEqual([]);
  });

  it('caps pushes per person and folds the rest into one summary, but keeps every alert in the inbox', async () => {
    const syms = Array.from({ length: 8 }, (_, i) => `S${i}`);
    const t = setup({ rows: syms.map((s) => row(s)), quotes: syms.map((s) => q(s, 106)), tables: { watchlist: syms.map((s) => watch(U1, s)) } });
    const r = await runAlerts(t.d);
    expect(t.sent).toHaveLength(MAX_PER_RUN + 1);
    expect(t.sent.at(-1)!.msg).toMatchObject({ title: '3 more alerts', tag: `more:${NOW}`, url: '/' });
    expect(t.tables.notifications).toHaveLength(8);
    expect(r).toMatchObject({ notified: 8, sent: 6 });
  });

  it('deletes subscriptions the push service reports as gone and stops sending to them', async () => {
    const t = setup({ quotes: [q('W', 104)], tables: { push_subs: [sub(U1), sub(U1, 2)] }, send: (s) => (s.endpoint.endsWith('/1') ? { ok: false, gone: true, status: 410 } : { ok: true }) });
    const r = await runAlerts(t.d);
    expect(r.removed).toBe(1);
    expect(t.tables.push_subs!.map((s) => s.id)).toEqual([sub(U1, 2).id]);
    expect(t.tables.push_subs![0]!.last_ok_at).toBe(new Date(NOW).toISOString());
  });

  it('after the snapshot: exit signal on a close below the cloud, from closes only, once', async () => {
    const rows = [row('W'), row('H', { cloud: 'BELOW', score: 2, kijunPct: -3, date: '2026-12-09' })];
    const t = setup({ setupsOnly: true, rows, tables: { trades: [trade(U1, 'H')] } });
    const r = await runAlerts(t.d);
    expect(t.statusCalls()).toBe(0);
    expect(t.ohlcCalls()).toBe(0);
    expect(r.sent).toBe(1);
    expect(t.sent[0]!.msg).toMatchObject({ title: 'H: exit signal', tag: 'exit:NSE_EQ|H:2026-12-09' });
    expect(t.sent[0]!.msg.body).toMatch(/In your portfolio: closed below the Ichimoku cloud.*\nNext step: Book the profit/);
    expect(t.tables.notifications![0]).toMatchObject({ kind: 'exit', severity: 'critical' });
    expect(t.tables.alert_state).toEqual(expect.arrayContaining([expect.objectContaining({ user_id: U1, instrument_key: 'NSE_EQ|H', level: 'EXIT' })]));
    // Next day, same state: nothing new (alerts fire on a change of level).
    const next = setup({ setupsOnly: true, rows, tables: { trades: [trade(U1, 'H')], alert_state: t.tables.alert_state } });
    next.d.now = () => NOW + 86_400_000;
    expect((await runAlerts(next.d)).sent).toBe(0);
  });

  it('pushes high-risk news on my stocks after the snapshot, when setup alerts are on', async () => {
    const plans = [{ key: 'NSE_EQ|W', sym: 'W', verdict: 'WATCH', gates: [{ id: 'news', status: 'FAIL', reason: 'Fraud probe reported.' }] }];
    const t = setup({ setupsOnly: true, plans, rows: [row('W', { date: '2026-12-09' })] });
    await runAlerts(t.d);
    expect(t.sent.map((s) => s.msg.tag)).toEqual(['news:NSE_EQ|W:2026-12-09']);
    expect(t.tables.notifications![0]).toMatchObject({ kind: 'news', severity: 'warning' });
    const off = setup({ setupsOnly: true, plans, rows: [row('W', { date: '2026-12-09' })], tables: { alert_prefs: [{ user_id: U1, prefs: { setups: false } }] } });
    await runAlerts(off.d);
    expect(off.sent).toEqual([]);
  });

  it('is a no-op without active accounts', async () => {
    const t = setup({ tables: { profiles: [{ id: U3, active: false }] } });
    expect(await runAlerts(t.d)).toEqual({ people: 0, notified: 0, sent: 0, removed: 0 });
  });
});

describe('planning', () => {
  const person = (o: Partial<Person> = {}): Person => ({ id: U1, watchlist: [], trades: [], prefs: { ...DEFAULT_ALERTS }, states: new Map(), subs: [], ...o });
  const market = (o: Partial<Market> = {}): Market => ({ byKey: new Map(), quotes: new Map(), plans: [], date: '2026-12-08', momentum: [], open: true, ...o });
  const momentumFor = (sym: string) => {
    const r = row(sym);
    return { alert: { id: `mom:${r.key}:2026-12-09`, key: r.key, sym, kind: 'momentum' as const, tone: 'bull' as const, title: `Momentum starting: ${sym} +2.0%`, text: 'broke above the cloud today.' }, b: toBoardRow(r, undefined, undefined) };
  };

  it('market-wide momentum goes to people who keep it on, ranked higher on their own stocks', () => {
    const m = market({ byKey: new Map([[row('W').key, row('W')]]), momentum: [momentumFor('W'), momentumFor('Z')] });
    const on = planPerson(person({ watchlist: [watch(U1, 'W')] }), m, NOW).alerts;
    expect(on.map((a) => [a.id, a.kind, a.severity])).toEqual([
      ['mom:NSE_EQ|W:2026-12-09', 'momentum', 'info'],
      ['mom:NSE_EQ|Z:2026-12-09', 'momentum', 'info'],
    ]);
    expect(on[0]!.relevance).toBeGreaterThan(on[1]!.relevance);
    expect(on[0]!.action).toMatch(/^Early momentum/);
    expect(planPerson(person({ prefs: { ...DEFAULT_ALERTS, momentumOn: false } }), m, NOW).alerts).toEqual([]);
    expect(planPerson(person(), market({ momentum: m.momentum, open: false }), NOW).alerts).toEqual([]);
  });

  it('uses the stored health state and reports only changed states', () => {
    const r = row('W');
    const m = market({ byKey: new Map([[r.key, r]]), open: false });
    const p = person({ watchlist: [watch(U1, 'W')], states: new Map([[r.key, { level: 'WEAK' as const, peak: 6 }]]) });
    const first = planPerson(p, m, NOW);
    // WEAK -> STRONG on a close of 6: a "turned strong" alert and a new stored level.
    expect(first.alerts.map((a) => a.kind)).toEqual(['strong']);
    expect(first.states).toEqual([{ key: r.key, state: { level: 'STRONG', peak: 6 }, score: 6 }]);
    const same = planPerson(person({ ...p, states: new Map([[r.key, { level: 'STRONG' as const, peak: 6 }]]) }), m, NOW);
    expect(same).toEqual({ alerts: [], states: [] });
  });

  it('orders pushes critical first, then by relevance, and adds a summary past the cap', () => {
    const a = (id: string, severity: PersonalAlert['severity'], relevance: number): PersonalAlert => ({ id, key: `NSE_EQ|${id}`, sym: id, kind: 'day', severity, relevance, title: id, text: 't', action: 'a' });
    const msgs = pushMessages([a('i', 'info', 99), a('c', 'critical', 10), a('w', 'warning', 50), a('p', 'positive', 60), a('i2', 'info', 98), a('i3', 'info', 1), a('i4', 'info', 0)], NOW);
    expect(msgs.map((m) => m.tag)).toEqual(['c', 'w', 'p', 'i', 'i2', `more:${NOW}`]);
    expect(msgs.at(-1)).toMatchObject({ title: '2 more alerts', body: 'i3 · i4' });
    expect(msgs[0]!.body).toBe('t\nNext step: a');
    expect(pushMessages([a('x', 'info', 1)], NOW)).toHaveLength(1);
  });
});

describe('supabase client', () => {
  it('sends a secret key as apikey only and a legacy service_role JWT in both headers', () => {
    expect(authHeaders('sb_secret_abc')).toEqual({ apikey: 'sb_secret_abc' });
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.c2ln';
    expect(authHeaders(jwt)).toEqual({ apikey: jwt, authorization: `Bearer ${jwt}` });
  });

  it('pages through large tables and inserts notifications ignoring duplicates', async () => {
    const tables: Tables = { trades: Array.from({ length: 2500 }, (_, i) => ({ id: String(i) })), notifications: [] };
    const fake = fakeSupabase(tables);
    const db = new Supabase({ url: 'https://example.supabase.co/', key: 'sb_secret_x', fetch: fake.fetch });
    expect(await db.selectAll('trades', 'id', 'id')).toHaveLength(2500);
    expect(fake.calls.map((c) => c.params.get('offset'))).toEqual(['0', '1000', '2000']);
    expect(fake.calls[0]!.headers).toMatchObject({ apikey: 'sb_secret_x' });
    expect(fake.calls[0]!.headers.authorization).toBeUndefined();
    const row1 = { user_id: U1, dedupe_key: 'k1' };
    expect(await db.insertNew('notifications', [row1], 'user_id,dedupe_key', 'user_id,dedupe_key')).toEqual([row1]);
    expect(await db.insertNew('notifications', [row1, { user_id: U1, dedupe_key: 'k2' }], 'user_id,dedupe_key', 'user_id,dedupe_key')).toEqual([{ user_id: U1, dedupe_key: 'k2' }]);
    expect(fake.calls.at(-1)!.headers.prefer).toBe('resolution=ignore-duplicates,return=representation');
  });

  it('throws with the status on an error response', async () => {
    const db = new Supabase({ url: 'https://example.supabase.co', key: 'k', fetch: (async () => new Response('{"message":"nope"}', { status: 401 })) as typeof fetch });
    await expect(db.selectAll('profiles', 'id', 'id')).rejects.toThrow(/401/);
  });
});
