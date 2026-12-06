/**
 * Upstox Market Data Feed V3 (websocket) decoder. Hand-rolled protobuf reader for the few fields the desk uses,
 * so the browser needs no protobuf library. Schema: MarketDataFeed.proto (proto3), checked Dec 2026:
 *   FeedResponse { Type type = 1; map<string, Feed> feeds = 2; int64 currentTs = 3; MarketInfo marketInfo = 4; }
 *   Feed { oneof { LTPC ltpc = 1; FullFeed fullFeed = 2; FirstLevelWithGreeks firstLevelWithGreeks = 3; } RequestMode requestMode = 4; }
 *   LTPC { double ltp = 1; int64 ltt = 2; int64 ltq = 3; double cp = 4; }
 *   FullFeed { oneof { MarketFullFeed marketFF = 1; IndexFullFeed indexFF = 2; } }
 *   MarketFullFeed { LTPC ltpc = 1; MarketOHLC marketOHLC = 4; int64 vtt = 6; ... }
 *   IndexFullFeed { LTPC ltpc = 1; MarketOHLC marketOHLC = 2; }
 *   FirstLevelWithGreeks { LTPC ltpc = 1; ... int64 vtt = 4; }
 *   MarketOHLC { repeated OHLC ohlc = 1; }  OHLC { string interval = 1; double open..close = 2..5; int64 vol = 6; int64 ts = 7; }
 *   MarketInfo { map<string, MarketStatus> segmentStatus = 1; ... }
 * Unknown fields are skipped, so additions to the schema do not break decoding.
 */

export type FeedType = 'initial_feed' | 'live_feed' | 'market_info';
export interface FeedTick {
  key: string;
  ltp: number;
  /** Last trade time, epoch ms. */
  ltt: number;
  /** Previous close. */
  cp: number | null;
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
}
export interface FeedMessage {
  type: FeedType;
  ts: number;
  ticks: FeedTick[];
  segmentStatus: Record<string, string>;
}

const TYPES: FeedType[] = ['initial_feed', 'live_feed', 'market_info'];
const MARKET_STATUS = ['PRE_OPEN_START', 'PRE_OPEN_END', 'NORMAL_OPEN', 'NORMAL_CLOSE', 'CLOSING_START', 'CLOSING_END'];

class Reader {
  pos: number;
  private view: DataView;
  constructor(
    private buf: Uint8Array,
    start = 0,
    readonly end = buf.length,
  ) {
    this.pos = start;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  get done() {
    return this.pos >= this.end;
  }
  /** Varints up to 2^53 exactly (timestamps, volumes); larger values lose precision but never throw. */
  varint(): number {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.end) throw new RangeError('truncated varint');
      const b = this.buf[this.pos++]!;
      result += (b & 0x7f) * mul;
      if (b < 0x80) return result;
      mul *= 128;
    }
    throw new RangeError('varint too long');
  }
  double(): number {
    if (this.pos + 8 > this.end) throw new RangeError('truncated double');
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }
  /** Returns [start, end) of a length-delimited field. */
  bytes(): [number, number] {
    const len = this.varint();
    const s = this.pos;
    if (s + len > this.end) throw new RangeError('truncated field');
    this.pos += len;
    return [s, s + len];
  }
  string(): string {
    const [s, e] = this.bytes();
    return new TextDecoder().decode(this.buf.subarray(s, e));
  }
  sub(): Reader {
    const [s, e] = this.bytes();
    return new Reader(this.buf, s, e);
  }
  skip(wire: number) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.bytes();
    else if (wire === 5) this.pos += 4;
    else throw new RangeError(`unsupported wire type ${wire}`);
  }
  /** Iterate fields: cb(fieldNumber, wireType) must consume the value or return false to skip it. */
  each(cb: (field: number, wire: number) => boolean | void) {
    while (!this.done) {
      const tag = this.varint();
      const field = Math.floor(tag / 8);
      const wire = tag & 7;
      const before = this.pos;
      const handled = cb(field, wire);
      if (handled === false || this.pos === before) this.skip(wire);
    }
  }
}

interface Ltpc {
  ltp: number;
  ltt: number;
  cp: number | null;
}
function readLtpc(r: Reader): Ltpc {
  const o: Ltpc = { ltp: NaN, ltt: 0, cp: null };
  r.each((f, w) => {
    if (f === 1 && w === 1) o.ltp = r.double();
    else if (f === 2 && w === 0) o.ltt = r.varint();
    else if (f === 4 && w === 1) o.cp = r.double();
    else return false;
  });
  return o;
}

interface Day {
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
}
function readOhlcList(r: Reader): Day | null {
  let day: Day | null = null;
  r.each((f, w) => {
    if (f !== 1 || w !== 2) return false;
    const o = r.sub();
    let interval = '';
    const d: Day = {};
    o.each((g, ww) => {
      if (g === 1 && ww === 2) interval = o.string();
      else if (g === 2 && ww === 1) d.open = o.double();
      else if (g === 3 && ww === 1) d.high = o.double();
      else if (g === 4 && ww === 1) d.low = o.double();
      else if (g === 6 && ww === 0) d.volume = o.varint();
      else return false;
    });
    if (interval === '1d') day = d;
  });
  return day;
}

/** Shared shape of MarketFullFeed / IndexFullFeed / FirstLevelWithGreeks: ltpc at 1, OHLC and volume at known numbers. */
function readFull(r: Reader, ohlcField: number, vttField: number) {
  let ltpc: Ltpc | null = null;
  let day: Day | null = null;
  let vtt: number | undefined;
  r.each((f, w) => {
    if (f === 1 && w === 2) ltpc = readLtpc(r.sub());
    else if (f === ohlcField && w === 2) day = readOhlcList(r.sub());
    else if (f === vttField && w === 0) vtt = r.varint();
    else return false;
  });
  return { ltpc: ltpc as Ltpc | null, day: day as Day | null, vtt };
}

function readFeed(r: Reader, key: string): FeedTick | null {
  let ltpc: Ltpc | null = null;
  let day: Day | null = null;
  let vol: number | undefined;
  r.each((f, w) => {
    if (w !== 2) return false;
    if (f === 1) ltpc = readLtpc(r.sub());
    else if (f === 2) {
      const ff = r.sub();
      ff.each((g, ww) => {
        if (ww !== 2) return false;
        const x = g === 1 ? readFull(ff.sub(), 4, 6) : g === 2 ? readFull(ff.sub(), 2, -1) : null;
        if (!x) return false;
        ltpc = x.ltpc;
        day = x.day;
        vol = x.vtt;
      });
    } else if (f === 3) {
      const x = readFull(r.sub(), -1, 4);
      ltpc = x.ltpc;
      vol = x.vtt;
    } else return false;
  });
  const l = ltpc as Ltpc | null;
  if (!l || !Number.isFinite(l.ltp) || l.ltp <= 0) return null;
  const d = day as Day | null;
  return { key, ltp: l.ltp, ltt: l.ltt, cp: l.cp && l.cp > 0 ? l.cp : null, open: d?.open, high: d?.high, low: d?.low, volume: vol ?? d?.volume };
}

export function decodeFeed(buf: Uint8Array): FeedMessage {
  const r = new Reader(buf);
  const msg: FeedMessage = { type: 'live_feed', ts: 0, ticks: [], segmentStatus: {} };
  r.each((f, w) => {
    if (f === 1 && w === 0) msg.type = TYPES[r.varint()] ?? 'live_feed';
    else if (f === 3 && w === 0) msg.ts = r.varint();
    else if (f === 2 && w === 2) {
      const e = r.sub();
      let key = '';
      let feed: [number, number] | null = null;
      e.each((g, ww) => {
        if (g === 1 && ww === 2) key = e.string();
        else if (g === 2 && ww === 2) feed = e.bytes();
        else return false;
      });
      if (key && feed) {
        const t = readFeed(new Reader(buf, feed[0], feed[1]), key);
        if (t) msg.ticks.push(t);
      }
    } else if (f === 4 && w === 2) {
      const mi = r.sub();
      mi.each((g, ww) => {
        if (g !== 1 || ww !== 2) return false;
        const e = mi.sub();
        let seg = '';
        let st = -1;
        e.each((h, x) => {
          if (h === 1 && x === 2) seg = e.string();
          else if (h === 2 && x === 0) st = e.varint();
          else return false;
        });
        if (seg) msg.segmentStatus[seg] = MARKET_STATUS[st] ?? `UNKNOWN_${st}`;
      });
    } else return false;
  });
  return msg;
}

/** The subscription request must be sent as a BINARY frame containing UTF-8 JSON. */
export function feedRequest(method: 'sub' | 'unsub' | 'change_mode', keys: string[], mode: 'ltpc' | 'full' = 'ltpc', guid = Math.random().toString(36).slice(2)): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(JSON.stringify({ guid, method, data: { mode, instrumentKeys: keys } })));
}
