/**
 * Headline impact and relevance. A transparent keyword model, not a prediction: every call carries the phrases that
 * produced it so the user can judge. Impact = likely direction of the price reaction; relevance = how much the item is
 * actually ABOUT this stock (vs a market round-up that merely names it) and how fresh and material it is.
 * The risk gate (`newsGate`) is separate and unchanged: it only looks for red flags.
 */
import type { NewsItem } from './intel';

export type Impact = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export interface NewsAssessment {
  impact: Impact;
  /** 1 = mild, 2 = moderate, 3 = strong. */
  strength: 1 | 2 | 3;
  /** Net keyword score, roughly -6..+6. */
  score: number;
  /** True when bullish and bearish cues both fired and roughly cancel. */
  mixed: boolean;
  relevance: number;
  relevanceLabel: 'HIGH' | 'MEDIUM' | 'LOW';
  /** Market round-up / "stocks to watch" style item. */
  roundup: boolean;
  /** Stock is named in the headline. */
  mentioned: boolean;
  reasons: string[];
}

type Rule = [RegExp, number, string];
// Order matters only for the reasons list; all matching rules add up. Specific phrases carry more weight than generic moves.
const RULES: Rule[] = [
  // Strong bearish: governance, credit, regulatory action.
  [/\bfraud\b|\bscam\b|\bmisappropriat|\bforensic audit/i, -3, 'fraud / forensic'],
  [/\bsebi\b.{0,40}\b(order|ban|bar(s|red)?|probe|notice|penalt|investigat)/i, -3, 'SEBI action'],
  [/\b(ed|cbi|income[- ]tax|gst)\b.{0,30}\b(raid|search|probe|arrest|notice)/i, -3, 'raid / probe'],
  [/\b(default(s|ed)?|insolvency|bankruptcy|liquidation)\b|\bnclt\b(?!.{0,40}\b(approv\w*|nod|clears?|sanction\w*)\b)/i, -3, 'default / insolvency'],
  [/\bauditor\b.{0,30}\b(resign|quit)|\bresign\w*.{0,30}\bauditor\b/i, -3, 'auditor exit'],
  [/\b(delist(ing|ed)?|trading (halt|suspend)\w*|suspended from trading)\b/i, -3, 'delisting / suspension'],
  [/\bprofit warning\b|\bguidance cut\b|\bcuts? (fy\d+ |its )?(guidance|outlook)\b|\blowers? (guidance|outlook)\b/i, -3, 'guidance cut'],
  [/\b(import alert|warning letter)\b/i, -3, 'FDA warning / import alert'],
  // Moderate bearish.
  [/\b(form 483|\d+ observations|oai status)\b/i, -2, 'FDA observations'],
  [/\bdowngrad(e|es|ed)\b|\bcredit rating (cut|lowered)/i, -2, 'downgrade'],
  [/\b(target (cut|lowered|slashed)|cuts? (price )?target|sell rating|underperform|underweight|reduce rating)\b/i, -2, 'negative broker call'],
  [/\b(profit|net income|pat|revenue|sales|ebitda|margins?|earnings)\b.{0,30}\b(falls?|fell|drops?|dropped|declines?|declined|slumps?|plunges?|down|dips?|shrinks?|contracts?|misses?|halves|tanks?)\b/i, -2, 'weaker earnings'],
  [/\b(miss(es|ed)?) (estimates|expectations|street)/i, -2, 'missed estimates'],
  [/\b(net )?loss (widens|deepens|jumps|rises)\b|\b(reports?|posts?|swings? to) (a )?(net )?loss\b/i, -2, 'loss'],
  [/\b(plunge[sd]?|crash(es|ed)?|tank(s|ed)?|nosedive[sd]?|hits? lower circuit|lower circuit)\b/i, -2, 'sharp fall'],
  [/\b(show[- ]cause|penalt(y|ies)|fined)\b/i, -2, 'penalty'],
  [/\bpledg(e|ed|ing)\b/i, -2, 'share pledge'],
  [/\b(strike|lockout|fire at|explosion|accident|product recall|recalls?|shutdown|plant (closure|shut))\b/i, -2, 'operational disruption'],
  [/\b(cfo|ceo|md|chairman|managing director)\b.{0,30}\b(resign\w*|quits?|steps? down|exit)/i, -2, 'top-level exit'],
  // Mild bearish.
  [/\b(stake sale|offer for sale|\bofs\b|block deal|bulk deal|promoters? (sells?|sold|offloads?|trims?|cuts?) (stake|holding)|qip)\b/i, -1, 'share supply (stake sale / issue)'],
  [/\b(falls?|fell|slips?|slipped|drops?|dropped|slumps?|declines?|tumbles?|sheds?|skids?|sinks?|loses|lower|sell-?offs?|under pressure)\b/i, -1, 'price down'],
  [/\b52-week low\b|\b(multi-year|record) low\b/i, -1, 'new low'],
  [/\bresign(s|ed|ation)?\b/i, -1, 'resignation'],
  // Strong bullish.
  [/\b(wins?|won|bags?|bagged|secures?|secured|receives?|received|lands?|bags)\b(?:(?!approv|derivative).){0,50}\b(order|contract|deal|project|tender|mandate)s?\b/i, 2, 'order / contract win'],
  [/\b(nclt|tribunal)\b.{0,40}\b(approv\w*|nod|clears?)\b.{0,60}\bresolution plan\b|\bresolution plan\b.{0,40}\b(approv\w*|nod|clear\w*)\b/i, 1, 'resolution plan approved'],
  [/\b(rs\.?|₹|inr)\s?[\d,.]+\s?(crore|cr|bn|billion)\b.{0,30}\b(order|contract|deal|project)/i, 1, 'large order size'],
  [/\b(guidance (raised|hiked|upgraded)|raises? (fy\d+ |its )?(guidance|outlook)|ups? (guidance|outlook))\b/i, 3, 'guidance raised'],
  [/\b(beats?|tops?|exceeds?|surpass(es)?) (estimates|expectations|street|forecasts?)/i, 2, 'beat estimates'],
  [/\b(profit|net income|pat|revenue|sales|ebitda|margins?|earnings)\b.{0,30}\b(jumps?|jumped|surges?|surged|rises?|rose|soars?|grows?|grew|climbs?|up|doubles?|triples?|expands?|improves?)\b/i, 2, 'stronger earnings'],
  [/\b(net )?loss narrows\b|\bturns? (profitable|to profit)\b|\breturns? to profit\b/i, 2, 'turnaround'],
  [/\b(upgrad(e|es|ed)|raises? (price )?target|target (raised|hiked|upped)|buy rating|outperform rating|overweight|initiates? (coverage )?with (a )?buy)\b/i, 2, 'positive broker call'],
  [/\b(usfda|fda|dcgi|cdsco|ema)\b.{0,40}\b(approv\w*|nod|clearance|eir|vai)\b/i, 2, 'regulatory approval'],
  [/\bpromoters? (buys?|bought|hikes?|raises?|increases?|ups?) (stake|holding)|\binsider buying\b/i, 2, 'promoter buying'],
  [/\b(buyback|share repurchase)\b/i, 2, 'buyback'],
  [/\b(debt[- ]free|deleverag\w*|prepays? debt|credit rating (upgrade|raised))\b/i, 2, 'stronger balance sheet'],
  [/\brecord (high|profit|revenue|sales|orders?|quarter)\b/i, 2, 'record'],
  [/\b(hits? upper circuit|upper circuit)\b/i, 2, 'upper circuit'],
  // Mild bullish.
  [/\b(52-week high|all-time high|lifetime high|record high)\b/i, 1, 'new high'],
  [/\b(bonus issue|bonus shares|stock split|special dividend|interim dividend|final dividend|dividend)\b/i, 1, 'shareholder payout'],
  [/\b(approv(al|es|ed)|nod|clearance)\b/i, 1, 'approval'],
  [/\b(acquires?|acquisition|merger|partnership|joint venture|ties? up|tie-up|collaborat\w*|signs? (an? )?(mou|pact|agreement))\b/i, 1, 'deal / partnership'],
  [/\b(capacity expansion|expands?|new plant|commission(s|ed)|launch(es|ed)?|capex)\b/i, 1, 'expansion / launch'],
  [/\b(rall(y|ies|ied)|surges?|surged|soars?|soared|jumps?|jumped|zooms?|spurts?|gains?|gained|climbs?|rises?|rose|higher)\b/i, 1, 'price up'],
];

const ROUNDUP = /\b(stocks? to (watch|buy|track)|top (gainers|losers)|market (live|wrap|update|today|outlook)|sensex|nifty( 50| bank)?\b|closing bell|opening bell|smids|midcaps?|smallcaps?|buzzing stocks|stocks in (news|focus)|trade setup|share market|stock market|dalal street|hot stocks|stocks? (that )?(moved|moving)|among (top )?(gainers|losers))/i;
const GENERIC = new Set(['limited', 'ltd', 'india', 'indian', 'industries', 'industry', 'company', 'corporation', 'corp', 'enterprises', 'laboratories', 'labs', 'the', 'and', 'of', 'services', 'holdings', 'financial', 'finance', 'technologies', 'tech', 'infra', 'power', 'bank', 'motors', 'steel', 'chemicals', 'pharma', 'pharmaceuticals', 'systems', 'solutions', 'products', 'international', 'global', 'energy', 'capital']);

/** Words that identify the company in a headline: the symbol plus the first distinctive word of its name. */
export function nameTokens(sym: string, name: string): string[] {
  const words = name.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !GENERIC.has(w));
  const out = new Set<string>([sym.toLowerCase()]);
  if (words[0]) out.add(words[0]);
  if (words[0] && words[1] && words[0].length <= 4) out.add(`${words[0]} ${words[1]}`);
  return [...out].filter((t) => t.length >= 3);
}

export function assessNews(n: Pick<NewsItem, 'title' | 'summary' | 'ts'>, ctx: { sym: string; name: string }, now: number): NewsAssessment {
  const reasons: string[] = [];
  let bull = 0;
  let bear = 0;
  const scan = (text: string, w: number) => {
    const hits = RULES.filter(([re]) => re.test(text));
    // "Profit jumps" also contains the generic move word "jumps": count the generic move only when nothing more
    // specific in the same direction fired, so one fact is not scored twice.
    const specific = (sign: number) => hits.some(([, pts, why]) => Math.sign(pts) === sign && !why.startsWith('price '));
    for (const [, pts, why] of hits) {
      if (why.startsWith('price ') && specific(Math.sign(pts))) continue;
      if (pts > 0) bull += pts * w;
      else bear += -pts * w;
      if (!reasons.includes(why)) reasons.push(why);
    }
  };
  scan(n.title, 1);
  if (n.summary) scan(n.summary, 0.5);
  const score = Math.round((bull - bear) * 10) / 10;
  const mixed = bull >= 1 && bear >= 1 && Math.abs(score) < 1.5;
  const impact: Impact = mixed || Math.abs(score) < 1 ? 'NEUTRAL' : score > 0 ? 'BULLISH' : 'BEARISH';
  const a = Math.abs(score);
  const strength: 1 | 2 | 3 = a >= 3 ? 3 : a >= 2 ? 2 : 1;

  const title = n.title.toLowerCase();
  const mentioned = nameTokens(ctx.sym, ctx.name).some((t) => new RegExp(`(^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(title));
  const roundup = ROUNDUP.test(n.title);
  const ageH = Math.max(0, (now - n.ts) / 3_600_000);
  let rel = mentioned ? 60 : 30;
  if (roundup) rel -= mentioned ? 20 : 15;
  if (impact !== 'NEUTRAL') rel += 6 * strength;
  rel += ageH < 24 ? 15 : ageH < 72 ? 5 : ageH > 120 ? -10 : 0;
  const relevance = Math.max(0, Math.min(100, Math.round(rel)));
  return {
    impact, strength, score, mixed, relevance, relevanceLabel: relevance >= 65 ? 'HIGH' : relevance >= 40 ? 'MEDIUM' : 'LOW', roundup, mentioned,
    reasons: mixed ? ['mixed signals', ...reasons] : reasons,
  };
}

/**
 * News pulse per stock: relevance- and recency-weighted sum of impact scores over the window. Positive = net bullish
 * news flow. Only items that name the stock count fully; round-ups count a quarter.
 */
export function newsPulse(items: readonly { score: number; relevance: number; roundup: boolean; ts: number }[], now: number): number {
  let s = 0;
  for (const x of items) {
    const decay = Math.exp(-Math.max(0, now - x.ts) / (3 * 86_400_000));
    s += x.score * (x.relevance / 100) * decay * (x.roundup ? 0.25 : 1);
  }
  return Math.round(s * 10) / 10;
}
