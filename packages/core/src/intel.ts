/**
 * News and event intelligence for the Trade Plan gates. Pure functions: fetching lives in the pipeline.
 * Honesty rules: a source that failed or does not cover something is UNKNOWN, never PASS.
 */
export type Severity = 'HIGH' | 'WATCH' | 'INFO';
export interface NewsItem {
  title: string;
  source: string;
  /** Epoch ms of publication. */
  ts: number;
  url: string;
  severity: Severity;
  /** The keyword that triggered HIGH/WATCH, shown so the classification is explainable. */
  why: string | null;
  summary?: string;
  thumbnail?: string;
}
export interface NewsCheck {
  /** false when the feed could not be read: the gate must then stay UNKNOWN. */
  ok: boolean;
  checkedAt: number;
  items: NewsItem[];
}

export type EventKind = 'RESULTS' | 'BOARD_MEETING' | 'DIVIDEND' | 'SPLIT' | 'BONUS' | 'RIGHTS' | 'OTHER';
export interface StockEvent {
  kind: EventKind;
  /** YYYY-MM-DD (ex-date for corporate actions). */
  date: string;
  text: string;
}
export interface EventCheck {
  ok: boolean;
  checkedAt: number;
  events: StockEvent[];
  /** True only when a source that lists results/board-meeting dates was read. Corporate-action sources do not. */
  coversResults: boolean;
}

// Whole-word-ish patterns. HIGH = could gap a stock down overnight or signals governance/credit trouble.
const HIGH: [RegExp, string][] = [
  [/\bfraud\b|\bscam\b|\bmisappropriat/i, 'fraud'],
  [/\bsebi\b.*\b(order|ban|bar(red)?|probe|notice|penalt|investigat)/i, 'SEBI action'],
  [/\b(ed|cbi|income[- ]tax)\b.*\b(raid|search|probe|arrest)/i, 'raid / probe'],
  [/\braid(s|ed)?\b/i, 'raid'],
  [/\b(default(s|ed)?|insolvency|bankruptcy|liquidation)\b|\bnclt\b(?!.{0,40}\b(approv\w*|nod|clears?|sanction\w*)\b)/i, 'default / insolvency'],
  [/\bauditor\b.*\b(resign|quit)|\bresign.*\bauditor\b/i, 'auditor resignation'],
  [/\b(cfo|ceo|md|chairman|promoter)\b.*\b(resign|quit|arrest|step(s|ped)? down)/i, 'top-level exit'],
  [/\bdowngrad(e|es|ed)\b/i, 'downgrade'],
  [/\b(delist(ing|ed)?|trading (halt|suspend)|suspended from trading)\b/i, 'delisting / suspension'],
  [/\b(show[- ]cause|penalt(y|ies)|fined)\b/i, 'penalty'],
  [/\b(pledg(e|ed|ing) (of )?(shares|stake))\b/i, 'share pledge'],
  [/\b(plunge[sd]?|crash(es|ed)?|tank(s|ed)?|nosedive)\b/i, 'sharp fall'],
  [/\bprofit warning\b|\bguidance cut\b|\bcuts? (fy\d+ )?guidance\b/i, 'guidance cut'],
];
const WATCH: [RegExp, string][] = [
  [/\b(falls?|slips?|drops?|slumps?|declines?)\b/i, 'price fall'],
  [/\b(block deal|bulk deal|stake sale|offer for sale|\bofs\b|qip)\b/i, 'large stake / issue'],
  [/\b(results?|q[1-4]\b|earnings)\b/i, 'results mention'],
  [/\b(sell rating|underperform|target cut|cuts? target)\b/i, 'negative rating'],
];

export function classifyHeadline(title: string): { severity: Severity; why: string | null } {
  for (const [re, why] of HIGH) if (re.test(title)) return { severity: 'HIGH', why };
  for (const [re, why] of WATCH) if (re.test(title)) return { severity: 'WATCH', why };
  return { severity: 'INFO', why: null };
}

const decode = (s: string) =>
  s.replace(/<!\[CDATA\[(.*?)\]\]>/gs, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
const tag = (block: string, name: string) => {
  const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return m ? decode(m[1]!) : '';
};

/** Parse an RSS 2.0 feed (Google News format: "Headline - Source" titles). Drops items older than maxAgeDays. */
export function parseNewsRss(xml: string, now: number, maxAgeDays = 7, limit = 12): NewsItem[] {
  const out: NewsItem[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const b = m[1]!;
    const raw = tag(b, 'title');
    const ts = Date.parse(tag(b, 'pubDate'));
    if (!raw || !Number.isFinite(ts) || now - ts > maxAgeDays * 86_400_000 || ts - now > 86_400_000) continue;
    const cut = raw.lastIndexOf(' - ');
    const title = cut > 0 ? raw.slice(0, cut) : raw;
    const source = tag(b, 'source') || (cut > 0 ? raw.slice(cut + 3) : 'unknown');
    out.push({ title, source, ts, url: tag(b, 'link'), ...classifyHeadline(title) });
    if (out.length >= limit) break;
  }
  return out.sort((a, b) => b.ts - a.ts);
}

interface RawUpstoxNews {
  heading?: unknown;
  summary?: unknown;
  thumbnail?: unknown;
  article_link?: unknown;
  published_time?: unknown;
}

const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '');

/**
 * Upstox News API (`GET /v2/news?category=instrument_keys`): `data` is an object keyed by instrument key whose
 * values are arrays of articles (the docs' table says array; the sample shows the keyed object, and both are
 * accepted here). Only the last 7 days are served. Classification uses the heading only: summaries mention
 * peers and the wider market, which would cause false HIGH flags.
 */
export function parseUpstoxNews(data: unknown, now: number, maxAgeDays = 7, limit = 12): Map<string, NewsItem[]> {
  const out = new Map<string, NewsItem[]>();
  const add = (key: string, rows: unknown) => {
    if (!Array.isArray(rows)) return;
    const list = out.get(key) ?? [];
    for (const r of rows as RawUpstoxNews[]) {
      const title = str(r?.heading);
      const ts = typeof r?.published_time === 'number' ? r.published_time : Number(r?.published_time);
      if (!title || !Number.isFinite(ts) || now - ts > maxAgeDays * 86_400_000 || ts - now > 86_400_000) continue;
      const url = str(r.article_link);
      let source = 'Upstox';
      try {
        const host = url ? new URL(url).hostname.replace(/^www\./, '') : '';
        if (host && !/(^|\.)upstox\.com$/.test(host)) source = host;
      } catch {
        /* keep default */
      }
      if (list.some((x) => x.title === title)) continue;
      list.push({ title, source, ts, url, ...classifyHeadline(title), summary: str(r.summary) || undefined, thumbnail: str(r.thumbnail) || undefined });
    }
    out.set(key, list.sort((a, b) => b.ts - a.ts).slice(0, limit));
  };
  if (Array.isArray(data)) {
    // Table form: an array of objects keyed by instrument, or flat articles carrying an instrument_key.
    for (const e of data as Record<string, unknown>[]) {
      if (e && typeof e === 'object' && typeof e.instrument_key === 'string') add(e.instrument_key, [e]);
      else if (e && typeof e === 'object') for (const [k, v] of Object.entries(e)) add(k, v);
    }
  } else if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) add(k, v);
  }
  return out;
}

/** Merge two news lists (e.g. Upstox + Google), dropping near-duplicate headlines, newest first. */
export function mergeNews(a: readonly NewsItem[], b: readonly NewsItem[], limit = 12): NewsItem[] {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 60);
  const seen = new Set<string>();
  const out: NewsItem[] = [];
  for (const x of [...a, ...b].sort((p, q) => q.ts - p.ts)) {
    const k = norm(x.title);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out.slice(0, limit);
}

export function eventKindOf(text: string): EventKind {
  if (/\b(split|sub-?division)\b/i.test(text)) return 'SPLIT';
  if (/\bbonus\b/i.test(text)) return 'BONUS';
  if (/\brights?\b/i.test(text)) return 'RIGHTS';
  if (/\bdividend\b/i.test(text)) return 'DIVIDEND';
  if (/\b(results?|earnings)\b/i.test(text)) return 'RESULTS';
  if (/\bboard meeting\b/i.test(text)) return 'BOARD_MEETING';
  return 'OTHER';
}

export interface GateOutcome {
  status: 'PASS' | 'FAIL' | 'UNKNOWN';
  reason: string;
}

export function newsGate(n: NewsCheck | null | undefined): GateOutcome {
  if (!n || !n.ok) return { status: 'UNKNOWN', reason: 'News feed could not be read; not verified.' };
  const high = n.items.filter((i) => i.severity === 'HIGH');
  if (high.length) return { status: 'FAIL', reason: `${high.length} high-risk headline${high.length > 1 ? 's' : ''} in the last 7 days (${[...new Set(high.map((h) => h.why))].join(', ')}).` };
  const watch = n.items.filter((i) => i.severity === 'WATCH').length;
  return { status: 'PASS', reason: `${n.items.length} headlines in 7 days, none high-risk${watch ? ` (${watch} worth a glance)` : ''}. Keyword screen only: read them.` };
}

/** Calendar days in the holding window: 10 trading sessions is about 14 calendar days. */
export function eventsGate(e: EventCheck | null | undefined, asOf: string, windowDays = 14): GateOutcome {
  if (!e || !e.ok) return { status: 'UNKNOWN', reason: 'Event source could not be read; not verified.' };
  const end = new Date(Date.parse(asOf) + windowDays * 86_400_000).toISOString().slice(0, 10);
  const hit = e.events.filter((x) => x.kind !== 'OTHER' && x.date > asOf && x.date <= end);
  if (hit.length) return { status: 'FAIL', reason: hit.map((x) => `${x.kind.replace('_', ' ').toLowerCase()} ${x.date}`).join('; ') + ' falls inside the holding window.' };
  if (!e.coversResults) return { status: 'UNKNOWN', reason: 'No dividend/split/bonus ex-date in the window, but no free source lists results or board-meeting dates: check the company calendar.' };
  return { status: 'PASS', reason: 'No results, board meeting or ex-date in the holding window.' };
}
