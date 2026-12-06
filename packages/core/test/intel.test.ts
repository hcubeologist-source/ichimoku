import { describe, expect, it } from 'vitest';
import { classifyHeadline, effectiveVerdict, eventKindOf, eventsGate, newsGate, parseNewsRss, type TradePlan } from '../src';

const NOW = Date.parse('2026-12-07T10:00:00Z');
const rss = (items: string[]) => `<rss><channel>${items.join('')}</channel></rss>`;
const item = (t: string, d: string) => `<item><title><![CDATA[${t}]]></title><link>http://x/${t.length}</link><pubDate>${d}</pubDate><source>Src</source></item>`;

describe('headline classification', () => {
  it('flags governance and credit trouble as HIGH', () => {
    expect(classifyHeadline('SEBI bars promoter, orders probe into XYZ').severity).toBe('HIGH');
    expect(classifyHeadline('XYZ defaults on bond payment').severity).toBe('HIGH');
    expect(classifyHeadline('Brokerage downgrades XYZ to sell').severity).toBe('HIGH');
  });
  it('does not flag routine headlines', () => {
    expect(classifyHeadline('XYZ wins Rs 500 crore order').severity).toBe('INFO');
    expect(classifyHeadline('XYZ shares slip 1% in early trade').severity).toBe('WATCH');
  });
});

describe('rss parsing', () => {
  it('drops stale items, splits source and sorts newest first', () => {
    const xml = rss([item('Old story - Foo', 'Sat, 28 Nov 2026 10:00:00 GMT'), item('New story - Bar', 'Mon, 07 Dec 2026 08:00:00 GMT'), item('Older story - Baz', 'Sat, 05 Dec 2026 08:00:00 GMT')]);
    const r = parseNewsRss(xml, NOW);
    expect(r.map((x) => x.title)).toEqual(['New story', 'Older story']);
  });
});

describe('gates', () => {
  it('failed feed is UNKNOWN, never PASS', () => {
    expect(newsGate({ ok: false, checkedAt: NOW, items: [] }).status).toBe('UNKNOWN');
    expect(newsGate(null).status).toBe('UNKNOWN');
    expect(eventsGate({ ok: false, checkedAt: NOW, events: [], coversResults: false }, '2026-12-07').status).toBe('UNKNOWN');
  });
  it('high-risk headline fails, clean feed passes', () => {
    const bad = parseNewsRss(rss([item('Fraud alleged at XYZ - Foo', 'Mon, 07 Dec 2026 08:00:00 GMT')]), NOW);
    expect(newsGate({ ok: true, checkedAt: NOW, items: bad }).status).toBe('FAIL');
    expect(newsGate({ ok: true, checkedAt: NOW, items: [] }).status).toBe('PASS');
  });
  it('event inside window fails; none without results coverage is UNKNOWN; with coverage PASS', () => {
    const ev = { ok: true, checkedAt: NOW, coversResults: false, events: [{ kind: eventKindOf('Dividend'), date: '2026-12-12', text: 'Dividend' }] };
    expect(eventsGate(ev, '2026-12-07').status).toBe('FAIL');
    expect(eventsGate({ ...ev, events: [] }, '2026-12-07').status).toBe('UNKNOWN');
    expect(eventsGate({ ...ev, events: [], coversResults: true }, '2026-12-07').status).toBe('PASS');
    expect(eventsGate({ ...ev, events: [{ kind: 'DIVIDEND', date: '2027-02-01', text: '' }] }, '2026-12-07').status).toBe('UNKNOWN');
  });
});

describe('effectiveVerdict', () => {
  const plan = (gates: [string, string][], verdict = 'WATCH') => ({ verdict, gates: gates.map(([id, status]) => ({ id, status })) }) as unknown as TradePlan;
  it('attestation only upgrades when events is the sole blocker', () => {
    expect(effectiveVerdict(plan([['news', 'PASS'], ['events', 'UNKNOWN'], ['adv', 'UNKNOWN']]), true)).toBe('BUY_SETUP');
    expect(effectiveVerdict(plan([['news', 'PASS'], ['events', 'UNKNOWN']]), false)).toBe('WATCH');
    expect(effectiveVerdict(plan([['news', 'UNKNOWN'], ['events', 'UNKNOWN']]), true)).toBe('WATCH');
    expect(effectiveVerdict(plan([['news', 'PASS'], ['events', 'FAIL']]), true)).toBe('WATCH');
  });
});
