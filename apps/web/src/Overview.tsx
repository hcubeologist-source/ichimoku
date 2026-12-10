/**
 * The personal top of the Dashboard: your book at a glance, what to buy now (ranked by odds), and what needs your
 * attention. Uses the same rules as the MCP top_buys tool and the alert job.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { EXTENDED_PCT, displayScore, healthOf, isFund, setupMetrics, setupStrength, sizeTiers, type BoardRow } from '@ichimoku/core';
import { useBoard } from './board';
import { useSnapshot } from './data';
import { lakhCrore, pct, rupees, signed } from './format';
import { HEALTH_TEXT, HEALTH_TONE } from './MyLists';
import { useBook, useMyStocks } from './positions';
import { useReadOnly } from './supabase';
import { TradeDialog, type Picked } from './trade';
import { Button, Card, Chip, Dot, Icons, Stat, StatStrip, cx } from './ui';
import { useInbox } from './inbox';

const tone = (n: number | null | undefined) => (n == null || Math.abs(n) < 0.005 ? 'text-muted' : n > 0 ? 'text-bull' : 'text-bear');

export interface BuyPick {
  b: BoardRow;
  m: ReturnType<typeof setupMetrics>;
  strength: number;
  kijun: number;
  above: number;
  stop: number | null;
  target: number | null;
  level: 'STRONG' | 'OK';
}

/** Confirmed, liquid, score >= 6, 0-6% above Kijun, health Strong/OK, reward:risk >= 1; ranked by win x reward:risk. */
export function topBuys(universe: BoardRow[], minScore = 6): BuyPick[] {
  const out: BuyPick[] = [];
  for (const b of universe) {
    const r = b.row;
    if (r.conf !== 1 || r.liq === 'POOR' || isFund(r) || displayScore(b.score) < minScore) continue;
    const h = healthOf(b);
    if (h.level === 'WEAK' || h.level === 'EXIT' || !h.kijun) continue;
    const above = (b.ltp / h.kijun - 1) * 100;
    if (above < 0 || above > EXTENDED_PCT) continue;
    const m = setupMetrics(r, { price: b.ltp });
    const strength = setupStrength(m);
    if (strength == null || m.rr == null || m.rr < 1) continue;
    out.push({ b, m, strength, kijun: h.kijun, above, level: h.level, stop: m.risk != null ? b.ltp * (1 - m.risk / 100) : null, target: m.upside != null ? b.ltp * (1 + m.upside / 100) : null });
  }
  return out.sort((x, y) => y.strength - x.strength || y.b.score - x.b.score);
}

export function Overview() {
  const real = useBook('real');
  const paper = useBook('paper');
  const mine = useMyStocks();
  const inbox = useInbox();
  const { universe } = useBoard();
  const snap = useSnapshot();
  const readOnly = useReadOnly();
  const [size, setSize] = useState<'all' | 'LARGE' | 'MID' | 'SMALL'>('all');
  const [trade, setTrade] = useState<null | { stock: Picked; target: number | null; stop: number | null; book: 'real' | 'paper' }>(null);
  const sizes = useMemo(() => sizeTiers(snap.data?.rows ?? []), [snap.data]);
  const picks = useMemo(() => topBuys(universe).filter((p) => size === 'all' || sizes.get(p.b.row.key) === size), [universe, size, sizes]);
  const attention = mine.items.filter((i) => (i.real || i.paper) && (i.health.level === 'EXIT' || i.health.level === 'WEAK')).sort((a, b) => (a.health.level === b.health.level ? 0 : a.health.level === 'EXIT' ? -1 : 1));
  const unread = inbox.filter((a) => !a.read);
  const critical = unread.filter((a) => a.severity === 'critical').length;
  const held = new Set(mine.items.filter((i) => i.real || i.paper).map((i) => i.b.row.key));
  const rs = real.summary;
  const ps = paper.summary;

  return (
    <div className="space-y-5">
      <StatStrip cols={4}>
        <Stat label="Portfolio value" value={real.rows.length ? lakhCrore(rs.currentValue) : '—'} sub={real.rows.length ? <span className={tone(rs.absoluteReturn)}>{signed(rs.absoluteReturn)} ({pct(rs.absoluteReturnPct)}) all time</span> : <Link to="/portfolio" className="text-accent">Add your investments</Link>} />
        <Stat label="Portfolio today" value={<span className={tone(rs.dayPnl)}>{real.rows.length ? signed(rs.dayPnl) : '—'}</span>} sub={real.rows.length ? `${pct(rs.dayPct)} · ${rs.openCount} holdings` : 'No holdings yet'} />
        <Stat label="Paper P&L" value={<span className={tone(ps.unrealized + ps.realized)}>{paper.rows.length ? signed(ps.unrealized + ps.realized) : '—'}</span>} sub={paper.rows.length ? `${ps.openCount} open · ${signed(ps.realized)} booked` : <Link to="/paper" className="text-accent">Start a paper trade</Link>} />
        <Stat label="Unread alerts" value={<span className={critical ? 'text-bear' : undefined}>{unread.length}</span>} sub={<Link to="/alerts" className="text-accent">{critical ? `${critical} need action now` : 'Open alerts'}</Link>} />
      </StatStrip>

      <div className={cx('grid gap-5', attention.length ? 'xl:grid-cols-[minmax(0,1fr)_22rem]' : '')}>
        <Card className="!p-0">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
            <div>
              <h2 className="text-[15px] font-semibold">Top buys now</h2>
              <p className="text-xs text-muted">Confirmed trend, liquid, score 6+, not extended (0-{EXTENDED_PCT}% above Kijun), reward:risk 1+. Ranked by win rate x reward:risk. This is the short list to act on; Momentum starting (below) is an earlier, looser screen of trends just turning up.</p>
            </div>
            <div className="flex gap-1 rounded-lg border border-line p-0.5 text-xs" role="group" aria-label="Size">
              {(['all', 'LARGE', 'MID', 'SMALL'] as const).map((s) => (
                <button key={s} type="button" aria-pressed={size === s} onClick={() => setSize(s)} className={cx('rounded-md px-2.5 py-1 font-semibold', size === s ? 'bg-surface2 text-fg' : 'text-muted hover:text-fg')}>{s === 'all' ? 'All sizes' : s[0] + s.slice(1).toLowerCase()}</button>
              ))}
            </div>
          </div>
          {picks.length === 0 ? (
            <p className="px-5 py-10 text-center text-sm text-muted">No stock passes every rule right now. That is a signal too: wait, or look at Starting and Fresh setups on the Scanner.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table num w-full min-w-[920px] text-sm">
                <thead>
                  <tr className="text-left">
                    <th className="w-8 !pl-4 sm:!pl-5">#</th><th>Stock</th><th className="text-right">Price</th><th className="text-right">Today</th><th>Score</th>
                    <th className="text-right">Win rate</th><th className="text-right">Upside</th><th className="text-right">Risk</th><th className="text-right">Reward:risk</th>
                    <th className="text-right">Buy up to</th><th className="text-right">Stop</th><th className="!pr-4 sm:!pr-5" />
                  </tr>
                </thead>
                <tbody>
                  {picks.slice(0, 10).map((p, i) => (
                    <tr key={p.b.row.key}>
                      <td className="!pl-4 text-muted sm:!pl-5">{i + 1}</td>
                      <td>
                        <Link to="/stock/$key" params={{ key: p.b.row.key }} className="font-semibold hover:underline">{p.b.row.sym}</Link>
                        {held.has(p.b.row.key) && <Chip tone="accent" className="ml-1.5">Held</Chip>}
                        <span className="block max-w-48 truncate text-xs text-muted">{p.b.row.name}</span>
                      </td>
                      <td className="text-right">{rupees(p.b.ltp)}</td>
                      <td className={cx('text-right', tone(p.b.dayPct))}>{pct(p.b.dayPct)}</td>
                      <td><b>{displayScore(p.b.score)}</b><span className="text-muted">/7</span> <Dot tone={HEALTH_TONE[p.level]}>{HEALTH_TEXT[p.level]}</Dot></td>
                      <td className="text-right font-semibold">{p.m.win != null ? `${Math.round(p.m.win * 100)}%` : '—'}<span className="block text-[11px] font-normal text-muted">{p.m.n} signals</span></td>
                      <td className="text-right text-bull">{pct(p.m.upside, 1)}<span className="block text-[11px] text-muted">~{p.m.days} sessions</span></td>
                      <td className="text-right text-bear">{p.m.risk != null ? `${p.m.risk.toFixed(1)}%` : '—'}</td>
                      <td className="text-right font-semibold">{p.m.rr?.toFixed(1)}</td>
                      <td className="text-right">{rupees(p.kijun * (1 + EXTENDED_PCT / 100))}</td>
                      <td className="text-right">{p.stop != null ? rupees(p.stop) : '—'}</td>
                      <td className="!pr-4 text-right sm:!pr-5">
                        {!readOnly && <span className="inline-flex gap-1">
                          <Button size="sm" variant="primary" onClick={() => setTrade({ book: 'real', stock: pickOf(p.b), stop: p.stop, target: p.target })}>Buy</Button>
                          <Button size="sm" onClick={() => setTrade({ book: 'paper', stock: pickOf(p.b), stop: p.stop, target: p.target })}>Paper</Button>
                        </span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="border-t border-line px-4 py-2.5 text-[11px] text-muted sm:px-5">Win rate: how often past signals on this stock reached +5% before the stop. Historical, not a promise. Confirm the regime and news before buying.</p>
        </Card>

        {attention.length > 0 && (
          <Card className="!p-0">
            <div className="flex items-center gap-2 border-b border-line px-4 py-3"><span className="text-warn">{Icons.warn}</span><h2 className="text-[15px] font-semibold">Needs attention</h2></div>
            <ul>
              {attention.slice(0, 8).map((i) => (
                <li key={i.b.row.key} className="border-b border-line/70 px-4 py-3 last:border-0">
                  <div className="flex items-center justify-between gap-2">
                    <Link to="/stock/$key" params={{ key: i.b.row.key }} className="font-semibold hover:underline">{i.b.row.sym}</Link>
                    <Dot tone={HEALTH_TONE[i.health.level]}>{HEALTH_TEXT[i.health.level]}</Dot>
                  </div>
                  <p className="mt-0.5 text-xs text-muted">{i.real ? 'Portfolio' : 'Paper'} · {i.health.reasons[0]}</p>
                  <p className="mt-1 text-xs"><b>{i.step.label}.</b> {i.step.text}</p>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
      {trade && <TradeDialog book={trade.book} onClose={() => setTrade(null)} initial={{ stock: trade.stock, side: 'buy', target: trade.target ? Math.round(trade.target * 20) / 20 : null, stop: trade.stop ? Math.round(trade.stop * 20) / 20 : null }} />}
    </div>
  );
}

const pickOf = (b: BoardRow): Picked => ({ key: b.row.key, sym: b.row.sym, name: b.row.name, ex: b.row.ex === 'BSE' ? 'BSE' : 'NSE' });
