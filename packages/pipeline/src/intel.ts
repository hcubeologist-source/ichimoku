import { Priority, eventKindOf, parseNewsRss, parseUpstoxDate, type EventCheck, type NewsCheck, type StockEvent } from '@ichimoku/core';
import type { UpstoxClient } from '@ichimoku/upstox';

const FETCH_TIMEOUT = 10_000;

/** Upstox News API (primary): 30 keys per call. Throws on failure so the caller marks the whole batch as not read. */
export async function fetchUpstoxNews(client: Pick<UpstoxClient, 'news'>, keys: string[], now: number): Promise<Map<string, NewsCheck>> {
  const m = await client.news(keys, now, { priority: Priority.BACKFILL });
  return new Map([...m].map(([k, items]) => [k, { ok: true, checkedAt: now, items }]));
}

/** Google News RSS (public feed, no key). Company-name phrase search, last 7 days. A failed fetch is ok:false, never "no news". */
export async function fetchNews(name: string, now: number, fetchImpl: typeof fetch = fetch): Promise<NewsCheck> {
  const q = encodeURIComponent(`"${name.replace(/\b(limited|ltd\.?)\b/gi, '').trim()}" stock when:7d`);
  try {
    const res = await fetchImpl(`https://news.google.com/rss/search?q=${q}&hl=en-IN&gl=IN&ceid=IN:en`, { signal: AbortSignal.timeout(FETCH_TIMEOUT) });
    if (!res.ok) return { ok: false, checkedAt: now, items: [] };
    return { ok: true, checkedAt: now, items: parseNewsRss(await res.text(), now) };
  } catch {
    return { ok: false, checkedAt: now, items: [] };
  }
}

/** Upstox corporate actions: official, needs no extra credentials, but lists ex-dates only (no results dates). */
export async function fetchEvents(client: Pick<UpstoxClient, 'corporateActions'>, isin: string, now: number): Promise<EventCheck> {
  try {
    const acts = (await client.corporateActions(isin)) ?? [];
    const events: StockEvent[] = [];
    for (const a of acts) {
      const raw = a.expiry_date ?? '';
      const date = parseUpstoxDate(raw) ?? (/^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null);
      if (!date) continue;
      events.push({ kind: eventKindOf(a.name), date, text: `${a.name}${a.ratio ? ` ${a.ratio}` : ''}${a.amount ? ` Rs ${a.amount}` : ''}` });
    }
    return { ok: true, checkedAt: now, events, coversResults: false };
  } catch {
    return { ok: false, checkedAt: now, events: [], coversResults: false };
  }
}
