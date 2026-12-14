/**
 * Floating portfolio widget: a small always-on-top window (Document Picture-in-Picture, desktop Chrome/Edge 116+) with
 * the real-book holdings, P&L and long/short badges, visible over other apps while this window is minimized.
 * The browser only opens it from a click, so the header's Pop out button does that; the content is a React portal
 * into the pop-up, so it keeps updating from the same live prices as the rest of the app.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { create } from 'zustand';
import { useMarket } from './data';
import { lakhCrore, pct, signed } from './format';
import { setKeepAlive } from './live';
import { useBook } from './positions';
import { useUI } from './store';

interface PipApi { requestWindow: (o?: { width?: number; height?: number }) => Promise<Window>; window: Window | null }
const pipApi = () => (typeof window === 'undefined' ? undefined : (window as unknown as { documentPictureInPicture?: PipApi }).documentPictureInPicture);
export const widgetSupported = () => !!pipApi();

const SIZES = { full: { width: 268, height: 460 }, compact: { width: 232, height: 190 }, strip: { width: 300, height: 52 } } as const;
const useWin = create<{ win: Window | null; set: (w: Window | null) => void }>((set) => ({ win: null, set: (win) => set({ win }) }));

export function PopOutButton() {
  const enabled = useUI((s) => s.settings.widget);
  const size = useUI((s) => s.settings.widgetSize);
  const win = useWin((s) => s.win);
  const setWin = useWin((s) => s.set);
  const open = useCallback(async () => {
    const api = pipApi();
    if (!api) return;
    if (api.window) { api.window.close(); return; }
    const w = await api.requestWindow(SIZES[size]);
    w.addEventListener('pagehide', () => setWin(null));
    setWin(w);
  }, [size, setWin]);
  if (!enabled || !widgetSupported()) return null;
  return (
    <button type="button" onClick={open} title={win ? 'Close the floating widget' : 'Float your portfolio over other windows'} className="hidden min-h-9 items-center gap-1.5 rounded-lg border border-line px-2.5 text-xs font-semibold text-muted hover:bg-surface2 hover:text-fg sm:inline-flex">
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="14" rx="2" /><rect x="12" y="11" width="8" height="5" rx="1" /></svg>
      {win ? 'Close widget' : 'Pop out'}
    </button>
  );
}

const CSS = `
*{box-sizing:border-box}html,body{margin:0;background:#000;color:#eceef2;font:12px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
.w{padding:12px 12px 8px}.hd{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}
.t{font-size:10.5px;color:#8d93a0;letter-spacing:.04em}.big{font-size:22px;font-weight:600;line-height:1.1}
.g{color:#34d399}.r{color:#f87171}.m{color:#8d93a0}
.sp{display:flex;height:4px;border-radius:2px;overflow:hidden;gap:2px;margin:10px 0 6px}
.rw{display:grid;grid-template-columns:22px 1fr auto;gap:10px;align-items:center;padding:7px 4px;border-radius:8px;cursor:pointer}
.rw:hover{background:#15171b}.rw.c{grid-template-columns:18px 1fr auto;padding:4px}
.sd{width:22px;height:22px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:11px}
.c .sd{width:18px;height:18px;font-size:9px}
.L{background:#000;border:1px solid #4b4f58;color:#fff}.S{background:#3a2552;border:1px solid #3a2552;color:#c9a2ff}
.tg{font-size:10px;padding:1px 6px;border-radius:5px;margin-left:6px;font-weight:400}.tr{background:#4a1d1d;color:#f87171}.tg2{background:#12382a;color:#34d399}
.nm{font-weight:600}.rt{text-align:right}.sm{font-size:11px}.foot{text-align:center;font-size:11px;padding:6px 0 2px;color:#8d93a0}
.strip{display:flex;align-items:center;gap:10px;padding:14px 14px}
`;

function Shell({ win, children }: { win: Window; children: ReactNode }) {
  useEffect(() => {
    const st = win.document.createElement('style');
    st.textContent = CSS;
    win.document.head.append(st);
    return () => st.remove();
  }, [win]);
  return createPortal(children, win.document.body);
}

export function FloatingPortfolio() {
  const win = useWin((s) => s.win);
  const size = useUI((s) => s.settings.widgetSize);
  const enabled = useUI((s) => s.settings.widget);
  // Turning the setting off closes a widget that is open.
  useEffect(() => { if (!enabled) pipApi()?.window?.close(); }, [enabled]);
  // The window opens at the chosen size. Resizing an open one is only allowed from a click inside it, so a size picked
  // in Settings meanwhile applies next time; a refused resize is ignored.
  useEffect(() => {
    if (!win || !(win.document.hasFocus?.() ?? false)) return;
    try { win.resizeTo(SIZES[size].width, SIZES[size].height + (win.outerHeight - win.innerHeight)); } catch { /* needs user activation */ }
  }, [size, win]);
  // While the widget is open the app must not wind down its feed because its own window is hidden.
  useEffect(() => { setKeepAlive(!!win && enabled); return () => setKeepAlive(false); }, [win, enabled]);
  if (!win || !enabled) return null;
  return <Shell win={win}><Body win={win} size={size} /></Shell>;
}

function Body({ win, size }: { win: Window; size: 'full' | 'compact' | 'strip' }) {
  const v = useBook('real');
  const navigate = useNavigate();
  const qc = useQueryClient();
  const market = useMarket();
  const [now, setNow] = useState(() => new Date());
  // The main window's timers are throttled to about one a minute once it is minimized; this window's are not, so it
  // asks for fresh prices itself.
  useEffect(() => {
    const refresh = () => void qc.refetchQueries({ queryKey: ['quotes-all'] });
    const i = win.setInterval(refresh, market.open ? 15_000 : 120_000);
    return () => win.clearInterval(i);
  }, [win, qc, market.open]);
  useEffect(() => { const i = win.setInterval(() => setNow(new Date()), 5000); return () => win.clearInterval(i); }, [win]);
  const s = v.summary;
  const open = v.positions.filter((p) => p.status === 'OPEN');
  // Higher to lower return %; a tag shows only once the price has reached or crossed the stop or the target.
  const rows = open.map((p) => {
    const short = p.qty < 0, l = p.ltp;
    const stopHit = l != null && p.stop != null && (short ? l >= p.stop : l <= p.stop);
    const targetHit = l != null && p.target != null && (short ? l <= p.target : l >= p.target);
    return { p, tag: stopHit ? 'stop hit' : targetHit ? 'target hit' : null, stopHit };
  }).sort((a, b) => (b.p.unrealizedPct ?? -Infinity) - (a.p.unrealizedPct ?? -Infinity));
  const cls = (n: number | null | undefined) => (n == null || n === 0 ? 'm' : n > 0 ? 'g' : 'r');
  const up = open.filter((p) => (p.unrealized ?? 0) > 0).length, down = open.filter((p) => (p.unrealized ?? 0) < 0).length;
  const stops = rows.filter((x) => x.stopHit).length;
  const go = (key: string | null) => { if (!key) return; window.focus(); void navigate({ to: '/stock/$key', params: { key } }); };

  if (size === 'strip') return (
    <div className="strip"><span className="t">P&amp;L</span><span className={`${cls(s.unrealized)} nm`}>{signed(s.unrealized)}</span><span className={cls(s.unrealized)}>{pct(s.unrealizedPct)}</span>{stops > 0 && <><span className="m">·</span><span className="r sm">{stops} stop hit</span></>}</div>
  );

  const shown = size === 'compact' ? rows.slice(0, 3) : rows;
  return (
    <div className="w">
      {size === 'full' ? <>
        <div className="hd"><span className="t">PORTFOLIO · LIVE</span></div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
          <div><div className="t">Unrealized P&amp;L</div><div className={`big ${cls(s.unrealized)}`}>{signed(s.unrealized)}</div></div>
          <div className="rt"><div className={cls(s.unrealized)} style={{ fontSize: 13 }}>{pct(s.unrealizedPct)}</div><div className="m sm">on {lakhCrore(s.openCost)}</div></div>
        </div>
        <div className="sp"><div style={{ flex: up || 1, background: up ? '#34d399' : '#22252b' }} /><div style={{ flex: down || 0.0001, background: '#f87171' }} /></div>
        <div className="m sm" style={{ marginBottom: 4 }}>{up} up · {down} down · {open.length} holdings</div>
      </> : <div className="hd"><span className={`${cls(s.unrealized)} nm`} style={{ fontSize: 15 }}>{signed(s.unrealized)}</span><span className={cls(s.unrealized)}>{pct(s.unrealizedPct)}</span></div>}
      {open.length === 0 && <div className="foot">No open holdings</div>}
      {shown.map(({ p, tag, stopHit }) => {
        const short = p.qty < 0;
        return size === 'compact' ? (
          <div key={p.symbol} className="rw c" onClick={() => go(p.key)}><div className={`sd ${short ? 'S' : 'L'}`} title={short ? 'Short' : 'Long'}>{short ? '▼' : '▲'}</div><span className="nm">{p.symbol}</span><span className={cls(p.unrealizedPct)}>{pct(p.unrealizedPct)}</span></div>
        ) : (
          <div key={p.symbol} className="rw" onClick={() => go(p.key)}>
            <div className={`sd ${short ? 'S' : 'L'}`} title={short ? 'Short' : 'Long'}>{short ? '▼' : '▲'}</div>
            <div><div className="nm">{p.symbol}{tag && <span className={stopHit ? 'tg tr' : 'tg tg2'}>{tag}</span>}</div><div className="m sm">{p.ltp != null ? p.ltp.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—'}</div></div>
            <div className={`rt ${cls(p.unrealized)}`}><div>{signed(p.unrealized)}</div><div className="sm">{pct(p.unrealizedPct)}</div></div>
          </div>
        );
      })}
      {size === 'full' && <div className="foot">Updated {now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })}</div>}
    </div>
  );
}
