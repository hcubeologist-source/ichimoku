/**
 * The personal top of the Dashboard: your book at a glance, today's picks (one list, see Picks.tsx) and what needs
 * your attention among stocks you hold or paper trade.
 */
import { Link } from '@tanstack/react-router';
import { lakhCrore, pct, signed } from './format';
import { HEALTH_TEXT, HEALTH_TONE } from './MyLists';
import { useBook, useMyStocks } from './positions';
import { Picks } from './Picks';
import { Card, Dot, Icons, Stat, StatStrip } from './ui';
import { useInbox } from './inbox';

const tone = (n: number | null | undefined) => (n == null || Math.abs(n) < 0.005 ? 'text-muted' : n > 0 ? 'text-bull' : 'text-bear');

export function Overview() {
  const real = useBook('real');
  const paper = useBook('paper');
  const mine = useMyStocks();
  const inbox = useInbox();
  const attention = mine.items.filter((i) => (i.real || i.paper) && (i.health.level === 'EXIT' || i.health.level === 'WEAK')).sort((a, b) => (a.health.level === b.health.level ? 0 : a.health.level === 'EXIT' ? -1 : 1));
  const unread = inbox.filter((a) => !a.read);
  const critical = unread.filter((a) => a.severity === 'critical').length;
  const rs = real.summary;
  const ps = paper.summary;

  return (
    <div className="space-y-5">
      <StatStrip cols={4}>
        <Stat label="Portfolio value" value={real.rows.length ? lakhCrore(rs.currentValue) : '—'} sub={real.rows.length ? <span className={tone(rs.absoluteReturn)}>{signed(rs.absoluteReturn)} ({pct(rs.absoluteReturnPct)}) all time</span> : <Link to="/portfolio" className="text-accent">Add your investments</Link>} />
        <Stat label="Portfolio today" value={<span className={tone(rs.dayPnl)}>{real.rows.length ? signed(rs.dayPnl) : '—'}</span>} sub={real.rows.length ? `${pct(rs.dayPct)} · ${rs.openCount} holdings` : 'No holdings yet'} />
        <Stat className="hidden sm:block" label="Paper P&L" value={<span className={tone(ps.unrealized + ps.realized)}>{paper.rows.length ? signed(ps.unrealized + ps.realized) : '—'}</span>} sub={paper.rows.length ? `${ps.openCount} open · ${signed(ps.realized)} booked` : <Link to="/paper" className="text-accent">Start a paper trade</Link>} />
        <Stat className="hidden sm:block" label="Unread alerts" value={<span className={critical ? 'text-bear' : undefined}>{unread.length}</span>} sub={<Link to="/alerts" className="text-accent">{critical ? `${critical} need action now` : 'Open alerts'}</Link>} />
      </StatStrip>

      <Picks />

      <div>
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
    </div>
  );
}
