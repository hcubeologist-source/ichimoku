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
  [/\b(default(s|ed)?|insolvency|bankruptcy|nclt|liquidation)\b/i, 'default / insolvency'],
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
