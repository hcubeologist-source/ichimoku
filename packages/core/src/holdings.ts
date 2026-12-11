/**
 * Holdings from dated buys and sells (real investments and paper trades share these rules), the way the owner's
 * investment sheet computes them:
 * - Average cost. A buy adds quantity and cost; a sell books (sell price - average cost) x quantity as realized P&L and
 *   lowers the cost at average cost. Selling everything moves the stock to Exited with its realized P&L; buying it
 *   again opens a new position on the same row (realized P&L keeps adding up).
 * - Intraday: shares bought and sold on the same day (a buy then a sell, or a short sell then a buy back) are matched
 *   against each other first. Their profit or loss is realized, but they never count as capital invested, because
 *   intraday trades may be done on margin. Only what is left over after matching is a normal (delivery) trade.
 * - Capital invested = the peak of money put in (delivery buys minus sells, in date order). Cash from sales = that peak
 *   minus the money still in. Absolute return = unrealized + realized, on capital invested.
 * Charges (optional) are added to the cost of a buy and taken from the proceeds of a sell.
 */

export type Book = 'real' | 'paper';
export type Side = 'buy' | 'sell';

export interface Txn {
  id?: string;
  book: Book;
  /** Instrument key, e.g. NSE_EQ|INE009A01021; null for a stock the app could not match. */
  key: string | null;
  symbol: string;
  name?: string | null;
  side: Side;
  qty: number;
  price: number;
  /** Trade date, YYYY-MM-DD. */
  date: string;
  charges?: number | null;
  target?: number | null;
  stop?: number | null;
  /** Entry order for trades on the same date (epoch ms or ISO). */
  createdAt?: string | number | null;
}

export interface Position {
  book: Book;
  key: string | null;
  symbol: string;
  name: string;
  /** Shares held; negative for a short position (sold first, not yet bought back). */
  qty: number;
  /** Average price per share of the open quantity: the buy price (long) or the sell price (short); 0 when exited. */
  avg: number;
  /** Cost of the open quantity; negative for a short (the money received). */
  invested: number;
  realized: number;
  /** Average cost of everything sold so far (base for the realized %). */
  soldCost: number;
  status: 'OPEN' | 'EXITED';
  /** Date the current open position started (first buy after the last full exit). */
  openedOn: string | null;
  lastDate: string;
  /** Target and stop from the latest trade that set them (below and above the entry for a short). */
  target: number | null;
  stop: number | null;
  /** Shares bought (sold, for a short) today: negative for a short. Base for today's P&L is the trade price, not the previous close. */
  boughtToday: { qty: number; cost: number };
  /** One sell closed the holding and went short in the same trade (worth a second look). */
  oversold: boolean;
  trades: number;
}

const stamp = (t: Txn) => (typeof t.createdAt === 'number' ? t.createdAt : t.createdAt ? Date.parse(t.createdAt) : 0) || 0;
const order = (a: Txn, b: Txn) => a.date.localeCompare(b.date) || stamp(a) - stamp(b); // ties keep input order, like the sheet's row order
const idOf = (t: Pick<Txn, 'book' | 'key' | 'symbol'>) => `${t.book}:${t.key ?? t.symbol.toUpperCase()}`;
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;


export interface IntradayMatch {
  book: Book;
  key: string | null;
  symbol: string;
  name: string;
  date: string;
  /** Shares matched (bought and sold the same day). */
  qty: number;
  /** Money in on the buy side of the matched shares (incl. charges). */
  cost: number;
  /** Profit or loss after charges. */
  pnl: number;
  /** Transactions used up completely by the matching. */
  txns: number;
}

/**
 * Pairs same-day buys and sells of a stock (whichever came first), up to the smaller of the two quantities. Returns the
 * matched part as intraday results and the leftovers (split transactions keep their id and a share of the charges).
 */
export function splitIntraday(txns: readonly Txn[]): { delivery: Txn[]; intraday: IntradayMatch[] } {
  const groups = new Map<string, Txn[]>();
  for (const t of [...txns].filter((x) => x.qty > 0 && x.price > 0).sort(order)) {
    const k = `${idOf(t)}@${t.date}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const delivery: Txn[] = [];
  const intraday: IntradayMatch[] = [];
  for (const list of groups.values()) {
    const buys = list.filter((t) => t.side === 'buy');
    const sells = list.filter((t) => t.side === 'sell');
    const matched = Math.min(buys.reduce((s, t) => s + t.qty, 0), sells.reduce((s, t) => s + t.qty, 0));
    if (!(matched > 1e-9)) {
      delivery.push(...list);
      continue;
    }
    const take = (side: Txn[]) => {
      let left = matched;
      let money = 0;
      let used = 0;
      for (const t of side) {
        const q = Math.min(left, t.qty);
        left -= q;
        const charges = Math.max(0, t.charges ?? 0);
        money += q * t.price + (charges * q) / t.qty * (t.side === 'buy' ? 1 : -1);
        if (q >= t.qty - 1e-9) used++;
        else if (q > 0) delivery.push({ ...t, qty: t.qty - q, charges: charges * (1 - q / t.qty) });
        if (q <= 0) delivery.push(t);
      }
      return { money, used };
    };
    const b = take(buys);
    const sl = take(sells);
    const first = list[0]!;
    intraday.push({ book: first.book, key: first.key, symbol: first.symbol, name: first.name ?? first.symbol, date: first.date, qty: matched, cost: b.money, pnl: sl.money - b.money, txns: b.used + sl.used });
  }
  return { delivery: delivery.sort(order), intraday };
}

const blank = (t: Pick<Txn, 'book' | 'key' | 'symbol' | 'name' | 'date'>): Position => ({ book: t.book, key: t.key, symbol: t.symbol, name: t.name ?? t.symbol, qty: 0, avg: 0, invested: 0, realized: 0, soldCost: 0, status: 'EXITED', openedOn: null, lastDate: t.date, target: null, stop: null, boughtToday: { qty: 0, cost: 0 }, oversold: false, trades: 0 });

export function holdingsOf(txns: readonly Txn[], today?: string): Position[] {
  const map = new Map<string, Position>();
  const { delivery, intraday } = splitIntraday(txns);
  // Intraday results are realized right away and keep the stock on the list even when nothing else is held.
  for (const m of intraday) {
    const id = idOf(m);
    const h = map.get(id) ?? blank(m);
    map.set(id, h);
    h.realized += m.pnl;
    h.soldCost += m.cost;
    h.trades += m.txns;
    if (m.date > h.lastDate) h.lastDate = m.date;
    if (m.name) h.name = m.name;
  }
  for (const t of delivery) {
    const id = idOf(t);
    let h = map.get(id);
    if (!h) {
      h = blank(t);
      map.set(id, h);
    }
    h.trades++;
    if (t.date > h.lastDate) h.lastDate = t.date;
    if (t.name) h.name = t.name;
    const charges = Math.max(0, t.charges ?? 0);
    const recent = !!today && t.date >= today;
    let q = t.qty;
    let ch = charges;
    if (t.side === 'buy') {
      if (h.qty < 0) {
        // Buying back a short: profit when the price is below the average sell price.
        const cover = Math.min(q, -h.qty);
        const cch = (ch * cover) / q;
        const avg = h.invested / h.qty;
        h.realized += cover * (avg - t.price) - cch;
        h.soldCost += cover * avg;
        h.invested += cover * avg;
        h.qty += cover;
        if (recent) h.boughtToday.qty = Math.max(h.boughtToday.qty, h.qty);
        q -= cover;
        ch -= cch;
        if (h.qty > -1e-9) {
          h.qty = 0;
          h.invested = 0;
          h.openedOn = null;
          h.boughtToday = { qty: 0, cost: 0 };
        }
        if (q <= 1e-9) continue;
      }
      if (h.qty === 0) {
        h.openedOn = t.date;
        h.target = null;
        h.stop = null;
      }
      h.invested += q * t.price + ch;
      h.qty += q;
      if (t.target) h.target = t.target;
      if (t.stop) h.stop = t.stop;
      // Bought in (or after) the current session: today's P&L on these shares starts from what was paid, not from the previous close.
      if (recent) {
        h.boughtToday.qty += q;
        h.boughtToday.cost += q * t.price;
      }
    } else {
      if (h.qty > 0) {
        const close = Math.min(q, h.qty);
        const cch = (ch * close) / q;
        const avg = h.invested / h.qty;
        h.realized += close * t.price - cch - close * avg;
        h.soldCost += close * avg;
        h.invested -= close * avg;
        h.qty -= close;
        if (recent) h.boughtToday.qty = Math.min(h.boughtToday.qty, h.qty);
        q -= close;
        ch -= cch;
        if (h.qty <= 1e-9) {
          h.qty = 0;
          h.invested = 0;
          h.openedOn = null;
          h.boughtToday = { qty: 0, cost: 0 };
        }
        if (q <= 1e-9) continue;
        h.oversold = true; // one sell that closes the holding and goes short: worth a second look
      }
      // Selling shares that are not held opens (or adds to) a short position: negative quantity, negative cost.
      if (h.qty === 0) {
        h.openedOn = t.date;
        h.target = null;
        h.stop = null;
      }
      h.invested -= q * t.price - ch;
      h.qty -= q;
      if (t.target) h.target = t.target;
      if (t.stop) h.stop = t.stop;
      if (recent) {
        h.boughtToday.qty -= q;
        h.boughtToday.cost -= q * t.price;
      }
    }
  }
  for (const h of map.values()) {
    h.status = h.qty !== 0 ? 'OPEN' : 'EXITED';
    h.avg = h.qty !== 0 ? h.invested / h.qty : 0;
    h.invested = round(h.invested);
    h.realized = round(h.realized);
    h.soldCost = round(h.soldCost);
  }
  return [...map.values()].sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === 'OPEN' ? -1 : 1));
}

export interface PriceOf {
  ltp: number;
  prevClose: number | null;
}

export interface ValuedPosition extends Position {
  ltp: number | null;
  value: number | null;
  unrealized: number | null;
  unrealizedPct: number | null;
  dayPnl: number | null;
  dayPct: number | null;
  /** Share of the book's current value, 0-100. */
  weight: number | null;
}

export function valueHoldings(hs: readonly Position[], price: (h: Position) => PriceOf | null | undefined): ValuedPosition[] {
  const out = hs.map((h): ValuedPosition => {
    const p = h.status === 'OPEN' ? price(h) : null;
    if (!p || !(p.ltp > 0)) return { ...h, ltp: p?.ltp ?? null, value: h.status === 'OPEN' ? null : 0, unrealized: h.status === 'OPEN' ? null : 0, unrealizedPct: null, dayPnl: null, dayPct: null, weight: null };
    const value = h.qty * p.ltp;
    const unrealized = value - h.invested;
    const older = h.qty - h.boughtToday.qty;
    const dayPnl = p.prevClose ? older * (p.ltp - p.prevClose) + (h.boughtToday.qty * p.ltp - h.boughtToday.cost) : h.boughtToday.qty ? h.boughtToday.qty * p.ltp - h.boughtToday.cost : null;
    const base = p.prevClose ? older * p.prevClose + h.boughtToday.cost : h.boughtToday.cost;
    return { ...h, ltp: p.ltp, value: round(value), unrealized: round(unrealized), unrealizedPct: h.invested ? (unrealized / Math.abs(h.invested)) * 100 : null, dayPnl: dayPnl == null ? null : round(dayPnl), dayPct: dayPnl != null && base ? (dayPnl / Math.abs(base)) * 100 : null, weight: null };
  });
  const total = out.reduce((s, h) => s + Math.abs(h.value ?? 0), 0);
  for (const h of out) h.weight = total > 0 && h.value != null && h.status === 'OPEN' ? (Math.abs(h.value) / total) * 100 : null;
  return out;
}

export interface PortfolioSummary {
  capitalInvested: number;
  currentValue: number;
  /** Cost of what is still held. */
  openCost: number;
  unrealized: number;
  unrealizedPct: number | null;
  realized: number;
  absoluteReturn: number;
  absoluteReturnPct: number | null;
  cashFromSales: number;
  /** Profit or loss of same-day buy/sell pairs (not part of capital invested). */
  intradayPnl: number;
  dayPnl: number;
  dayPct: number | null;
  /** XIRR per year, %; null when it cannot be solved. */
  xirr: number | null;
  since: string | null;
  days: number;
  openCount: number;
  exitedCount: number;
  /** Holdings without a live price (value counted at cost). */
  unpriced: number;
}

const dayMs = 86_400_000;
const toTime = (d: string) => Date.parse(`${d}T00:00:00Z`);

/** Annualized internal rate of return of dated cash flows (negative = money in), Newton with bisection fallback. */
export function xirr(flows: readonly { date: string; amount: number }[]): number | null {
  if (flows.length < 2 || !flows.some((f) => f.amount > 0) || !flows.some((f) => f.amount < 0)) return null;
  const t0 = Math.min(...flows.map((f) => toTime(f.date)));
  const ys = flows.map((f) => ({ y: (toTime(f.date) - t0) / (365 * dayMs), a: f.amount }));
  const npv = (r: number) => ys.reduce((s, f) => s + f.a / (1 + r) ** f.y, 0);
  let lo = -0.9999;
  let hi = 1000;
  if (npv(lo) * npv(hi) > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (npv(lo) * npv(mid) <= 0) hi = mid;
    else lo = mid;
    if (hi - lo < 1e-7) break;
  }
  return ((lo + hi) / 2) * 100;
}

export function summarize(txns: readonly Txn[], valued: readonly ValuedPosition[], today: string): PortfolioSummary {
  // The sheet sorts by date, then by row, so a sell written above a buy on the same day comes first.
  // Intraday pairs are left out of capital (they may be on margin); only their profit or loss is added back below.
  const { delivery: sorted, intraday } = splitIntraday(txns);
  const intradayPnl = intraday.reduce((s, m) => s + m.pnl, 0);
  const intradayToday = intraday.filter((m) => m.date === today).reduce((s, m) => s + m.pnl, 0);
  let net = 0;
  let peak = 0;
  const flows: { date: string; amount: number }[] = [];
  // Only the long side moves capital: short sales (and the buy-backs that close them) are margin trades, so they are left out.
  const run = new Map<string, number>();
  for (const t of sorted) {
    const id = idOf(t);
    let held = run.get(id) ?? 0;
    let long: number;
    if (t.side === 'buy') {
      long = t.qty - Math.min(t.qty, Math.max(0, -held));
      held += t.qty;
    } else {
      long = Math.min(t.qty, Math.max(0, held));
      held -= t.qty;
    }
    run.set(id, held);
    if (long <= 1e-9) continue;
    const v = long * t.price + (t.side === 'buy' ? 1 : -1) * Math.max(0, t.charges ?? 0) * (long / t.qty);
    net += t.side === 'buy' ? v : -v;
    peak = Math.max(peak, net);
    flows.push({ date: t.date, amount: t.side === 'buy' ? -v : v });
  }
  const open = valued.filter((h) => h.status === 'OPEN');
  const openCost = open.reduce((s, h) => s + Math.abs(h.invested), 0);
  // Value of the shares held; a short is a liability whose gain or loss is already in the unrealized figure.
  const currentValue = open.filter((h) => h.qty > 0).reduce((s, h) => s + (h.value ?? h.invested), 0);
  const unrealized = open.reduce((s, h) => s + (h.unrealized ?? 0), 0);
  const realized = valued.reduce((s, h) => s + h.realized, 0);
  const dayPnl = open.reduce((s, h) => s + (h.dayPnl ?? 0), 0) + intradayToday;
  // Sheet: base = value now + today's sale money (of stocks still held and priced) - today's P&L.
  const pricedHeld = new Set(open.filter((h) => h.dayPnl != null).map((h) => idOf(h)));
  const soldToday = sorted.filter((t) => t.side === 'sell' && t.date === today && pricedHeld.has(idOf(t))).reduce((s, t) => s + t.qty * t.price - Math.max(0, t.charges ?? 0), 0);
  const dayBase = currentValue + soldToday - dayPnl;
  const since = sorted[0]?.date ?? null;
  const days = since ? Math.max(0, Math.round((toTime(today) - toTime(since)) / dayMs)) : 0;
  const cashFromSales = Math.max(0, peak - net);
  // Same as the sheet's "current value + cash from sales - capital invested" for long trades, and it also takes in
  // intraday and short trades: everything booked plus everything open.
  const abs = unrealized + realized;
  // XIRR: money in on each buy date, money out on each sell date (already in `flows`), and what is still held counted
  // as received today. The sheet also adds cash from sales to this last flow, which counts every sale twice and
  // inflates the figure, so it is deliberately not copied here.
  if (currentValue > 0) flows.push({ date: today, amount: currentValue });
  return {
    capitalInvested: round(peak),
    currentValue: round(currentValue),
    openCost: round(openCost),
    unrealized: round(unrealized),
    unrealizedPct: openCost ? (unrealized / openCost) * 100 : null,
    realized: round(realized),
    absoluteReturn: round(abs),
    absoluteReturnPct: peak ? (abs / peak) * 100 : null,
    cashFromSales: round(cashFromSales),
    intradayPnl: round(intradayPnl),
    dayPnl: round(dayPnl),
    dayPct: dayBase > 0 ? (dayPnl / dayBase) * 100 : null,
    xirr: xirr(flows),
    since,
    days,
    openCount: open.length,
    exitedCount: valued.length - open.length,
    unpriced: open.filter((h) => h.value == null).length,
  };
}

// ---- CSV import ------------------------------------------------------------------------------------------------

export interface CsvTxn {
  line: number;
  date: string | null;
  name: string;
  /** As written: NSE:INFY, INFY, BOM:544937 or 544937. */
  symbol: string;
  exchange: 'NSE' | 'BSE' | null;
  side: Side | null;
  qty: number | null;
  price: number | null;
  errors: string[];
}

/** Split CSV text into rows (quotes, escaped quotes, commas and newlines inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === '\t') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim()));
}

const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };

/** 21-Sep-2026, 21 Sep 2026, 2026-09-21, 21/09/2026 or 21-09-2026 to 2026-09-21. */
export function parseDate(v: string): string | null {
  const s = v.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return valid(`${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`);
  m = /^(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/,]+(\d{2,4})$/.exec(s);
  if (m) {
    const mo = MONTHS[m[2]!.toLowerCase()];
    const y = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
    return mo ? valid(`${y}-${mo}-${m[1]!.padStart(2, '0')}`) : null;
  }
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return valid(`${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`);
  return null;
}
function valid(iso: string): string | null {
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === iso ? iso : null;
}

/** "₹1,212.90", "1212.9", "Rs. 1,212" to 1212.9. */
export function parseAmount(v: string): number | null {
  // Drop currency marks, including a rupee sign mangled to "?" or U+FFFD by a non-UTF-8 export.
  const s = v.replace(/rs\.?|inr/gi, '').replace(/[^0-9.-]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const norm = (h: string) => h.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z]/g, '');
const HEAD: Record<string, keyof Omit<CsvTxn, 'line' | 'errors' | 'exchange'> | 'value'> = {
  date: 'date', tradedate: 'date', stockname: 'name', name: 'name', stock: 'name', company: 'name', symbol: 'symbol', nsesymbol: 'symbol', ticker: 'symbol', code: 'symbol',
  action: 'side', side: 'side', type: 'side', buysell: 'side', quantity: 'qty', qty: 'qty', shares: 'qty', price: 'price', rate: 'price', tradevalue: 'value', value: 'value', amount: 'value',
};

/**
 * Rows of the "Transactions" sheet format: Date, Stock Name, Symbol, Action, Quantity, Price (₹), Trade Value (₹).
 * Column order does not matter (matched by header); Symbol and Trade Value are optional. Trade value is only checked
 * against quantity x price.
 */
export function parseTxnCsv(text: string): { rows: CsvTxn[]; missing: string[] } {
  const all = parseCsv(text);
  if (!all.length) return { rows: [], missing: ['date', 'name', 'side', 'qty', 'price'] };
  const head = all[0]!.map((h) => HEAD[norm(h)]);
  const col = (k: string) => head.indexOf(k as never);
  const missing = ['date', 'side', 'qty', 'price'].filter((k) => col(k) < 0);
  if (col('name') < 0 && col('symbol') < 0) missing.push('name or symbol');
  if (missing.length) return { rows: [], missing };
  const rows = all.slice(1).map((r, i): CsvTxn => {
    const get = (k: string) => (col(k) >= 0 ? (r[col(k)] ?? '').trim() : '');
    const errors: string[] = [];
    const date = parseDate(get('date'));
    if (!date) errors.push(`date "${get('date')}" not understood`);
    const sideRaw = get('side').toLowerCase();
    const side: Side | null = /^(b|buy|bought|purchase)/.test(sideRaw) ? 'buy' : /^(s|sell|sold|sale)/.test(sideRaw) ? 'sell' : null;
    if (!side) errors.push(`action "${get('side')}" should be Buy or Sell`);
    const qty = parseAmount(get('qty'));
    if (!(qty != null && qty > 0)) errors.push('quantity missing');
    const price = parseAmount(get('price'));
    if (!(price != null && price > 0)) errors.push('price missing');
    const value = parseAmount(get('value'));
    if (value != null && qty && price && Math.abs(value - qty * price) > Math.max(1, value * 0.005)) errors.push(`trade value ${value} differs from quantity x price (${round(qty * price)})`);
    let symbol = get('symbol').toUpperCase().replace(/\s+/g, '');
    let exchange: 'NSE' | 'BSE' | null = null;
    const m = /^(NSE|BSE|BOM)[:_|-](.+)$/.exec(symbol);
    if (m) {
      exchange = m[1] === 'NSE' ? 'NSE' : 'BSE';
      symbol = m[2]!;
    } else if (/^\d{6}$/.test(symbol)) exchange = 'BSE';
    else if (symbol) exchange = 'NSE';
    const name = get('name');
    if (!name && !symbol) errors.push('stock name or symbol missing');
    return { line: i + 2, date, name, symbol, exchange, side, qty: qty && qty > 0 ? qty : null, price: price && price > 0 ? price : null, errors };
  });
  return { rows, missing: [] };
}

/** CSV in the import format (round-trips through parseTxnCsv). */
export function txnsToCsv(txns: readonly Txn[]): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const mon = Object.keys(MONTHS);
  const d = (iso: string) => `${iso.slice(8, 10)}-${mon[Number(iso.slice(5, 7)) - 1]!.replace(/^./, (c) => c.toUpperCase())}-${iso.slice(0, 4)}`;
  const lines = ['Date,Stock Name,Symbol,Action,Quantity,Price,Trade Value'];
  for (const t of [...txns].sort(order)) {
    const ex = t.key?.startsWith('BSE') ? 'BSE' : 'NSE';
    lines.push([d(t.date), esc(t.name ?? t.symbol), `${ex}:${t.symbol}`, t.side === 'buy' ? 'Buy' : 'Sell', String(t.qty), t.price.toFixed(2), (t.qty * t.price).toFixed(2)].join(','));
  }
  return lines.join('\n');
}
