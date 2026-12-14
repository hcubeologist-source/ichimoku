/**
 * Live prices over Upstox's Market Data Feed V3 websocket. One connection per tab, shared by every component:
 * components register the keys they show (ref-counted) and the feed (un)subscribes as the set changes.
 * REST polling (data.ts) stays as the fallback and keeps OHLC/volume current; ticks are merged through the
 * same normaliser (mergeTick), so a websocket tick can never show a stale price as live.
 * Connection rules: the wss URL is single-use, so every (re)connect asks the worker for a fresh one; backoff up to
 * 60 s; closes after 60 s in a hidden tab; stops retrying when there are no credentials.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import { decodeFeed, feedRequest, mergeTick, type Quote } from '@ichimoku/core';
import { ApiError, api } from './api';

export type FeedStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'unavailable';
interface LiveState {
  quotes: Record<string, Quote>;
  status: FeedStatus;
  detail: string;
  segments: Record<string, string>;
  lastTick: number;
  subscribed: number;
}
export const useLive = create<LiveState>(() => ({ quotes: {}, status: 'idle', detail: '', segments: {}, lastTick: 0, subscribed: 0 }));

const MAX_KEYS = 2000; // LTPC allows 5,000; keep headroom
const set = (p: Partial<LiveState>) => useLive.setState(p);

/** True while the floating portfolio widget is open: the app then keeps its feed and refreshes going even when its own window is minimized or hidden. */
let keepAlive = false;
export const isKeepAlive = () => keepAlive;
export function setKeepAlive(on: boolean) {
  keepAlive = on;
  if (on) feed.wake();
}

class Feed {
  private ws: WebSocket | null = null;
  private refs = new Map<string, number>();
  private subscribed = new Set<string>();
  private retry = 0;
  /** True while a connect is awaiting its feed URL: a second connect then would open a second socket. */
  private connecting = false;
  /** When the socket opened: a connection only counts as healthy (resets backoff) after 30 s. */
  private openedAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  private pending = new Map<string, Quote>();
  private raf = 0;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) this.hiddenTimer = setTimeout(() => !keepAlive && this.close('hidden'), 60_000);
        else {
          if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
          if (!this.ws && this.refs.size) this.connect();
        }
      });
    }
  }

  /** Reconnects a socket the hidden-tab rule closed (the widget was opened afterwards). */
  wake() {
    if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
    if (!this.ws && this.refs.size) this.connect();
  }

  acquire(keys: string[]) {
    for (const k of keys) this.refs.set(k, (this.refs.get(k) ?? 0) + 1);
    this.scheduleSync();
  }
  release(keys: string[]) {
    for (const k of keys) {
      const n = (this.refs.get(k) ?? 0) - 1;
      if (n <= 0) this.refs.delete(k);
      else this.refs.set(k, n);
    }
    this.scheduleSync();
  }

  /** Debounced so a virtualised list scrolling past rows does not spam (un)subscribe frames. */
  private scheduleSync() {
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => this.sync(), 400);
  }

  private sync() {
    if (this.refs.size === 0) {
      if (this.ws) setTimeout(() => this.refs.size === 0 && this.close('idle'), 30_000);
      return;
    }
    if (!this.ws) {
      if (useLive.getState().status !== 'unavailable' && !this.timer) this.connect();
      return;
    }
    if (this.ws.readyState !== WebSocket.OPEN) return;
    const want = new Set([...this.refs.keys()].slice(0, MAX_KEYS));
    const add = [...want].filter((k) => !this.subscribed.has(k));
    const drop = [...this.subscribed].filter((k) => !want.has(k));
    if (add.length) this.ws.send(feedRequest('sub', add, 'full'));
    if (drop.length) this.ws.send(feedRequest('unsub', drop));
    this.subscribed = want;
    set({ subscribed: want.size });
  }

  private async connect() {
    if (this.connecting || this.ws) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    set({ status: this.retry ? 'reconnecting' : 'connecting' });
    let url: string;
    this.connecting = true;
    try {
      url = (await api<{ url: string }>('/api/market/feed-url')).url;
    } catch (e) {
      this.connecting = false;
      const code = e instanceof ApiError ? e.code : 'network';
      if (code === 'no_credentials' || code === 'token_invalid') {
        set({ status: 'unavailable', detail: code });
        this.timer = setTimeout(() => {
          this.timer = null;
          set({ status: 'idle' });
          if (this.refs.size) this.connect();
        }, 5 * 60_000);
        return;
      }
      const ra = e instanceof ApiError && typeof e.detail?.retryAfterSec === 'number' ? e.detail.retryAfterSec * 1000 : 0;
      return this.scheduleReconnect(code, ra);
    }
    this.connecting = false;
    if (this.ws || !this.refs.size) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      return this.scheduleReconnect('websocket blocked');
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.subscribed = new Set();
    ws.onopen = () => {
      this.openedAt = Date.now();
      set({ status: 'open', detail: '' });
      this.sync();
    };
    ws.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      try {
        const msg = decodeFeed(new Uint8Array(ev.data));
        if (Object.keys(msg.segmentStatus).length) set({ segments: msg.segmentStatus });
        const now = Date.now();
        const cur = useLive.getState().quotes;
        for (const t of msg.ticks) {
          const prev = this.pending.get(t.key) ?? cur[t.key];
          const q = mergeTick(prev, { key: t.key, ltp: t.ltp, ts: t.ltt || msg.ts || now, prevClose: t.cp ?? undefined, open: t.open, high: t.high, low: t.low, volume: t.volume }, now);
          if (q) this.pending.set(t.key, q);
        }
        if (msg.ticks.length && !this.raf) this.raf = document.hidden ? (setTimeout(() => this.flush(), 250) as unknown as number) : requestAnimationFrame(() => this.flush());
      } catch {
        /* a malformed frame is dropped, never shown */
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      // Upstox may accept and then drop the socket (e.g. another tab or device took the connection slot): only a
      // connection that lived 30 s resets the backoff, so a drop loop slows down instead of hammering /feed-url.
      if (this.openedAt && Date.now() - this.openedAt > 30_000) this.retry = 0;
      this.openedAt = 0;
      this.ws = null;
      this.subscribed = new Set();
      set({ subscribed: 0 });
      if (this.refs.size && !document.hidden) this.scheduleReconnect('closed');
      else set({ status: 'idle' });
    };
    ws.onerror = () => ws.close();
  }

  /** Ticks are applied once per animation frame, not once per message. */
  private flush() {
    this.raf = 0;
    if (!this.pending.size) return;
    const quotes = { ...useLive.getState().quotes };
    for (const [k, q] of this.pending) quotes[k] = q;
    this.pending.clear();
    set({ quotes, lastTick: Date.now() });
  }

  private scheduleReconnect(detail: string, atLeastMs = 0) {
    this.retry++;
    // 4 s, 8 s, 16 s … up to 2 min; REST polling keeps prices moving meanwhile.
    const wait = Math.max(atLeastMs, Math.min(120_000, 2000 * 2 ** Math.min(this.retry, 6)) * (0.75 + Math.random() * 0.5));
    set({ status: 'reconnecting', detail });
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.refs.size) this.connect();
    }, wait);
  }

  private close(why: string) {
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.subscribed = new Set();
    set({ status: 'idle', detail: why, subscribed: 0 });
  }
}

export const feed = new Feed();

/** Register keys with the shared websocket while the component is mounted. */
export function useFeedKeys(keys: string[], enabled = true) {
  const sig = enabled ? [...new Set(keys)].sort().join(',') : '';
  useEffect(() => {
    if (!sig) return;
    const ks = sig.split(',');
    feed.acquire(ks);
    return () => feed.release(ks);
  }, [sig]);
}
