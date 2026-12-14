import { useEffect, useMemo, useRef, useState } from 'react';
import { FloatingPortfolio, PopOutButton } from './FloatingPortfolio';
import { Link, Outlet, createRootRoute, createRoute, createRouter, lazyRouteComponent, useNavigate, useRouterState } from '@tanstack/react-router';
import { InstallButton, InstallPrompt, PushPrompt } from './install';
import { AdminOnly, DataBanner, ModeBadge, ReconnectBanner } from './components';
import { IndexStrip } from './IndexStrip';
import { useMarket, useSnapshot } from './data';

import { Login } from './Login';
import { AlertEngine, Bell } from './Notifications';
import { initials } from './initials';
import { useUI } from './store';
import { signOut, useIsAdmin, useSession } from './supabase';
import { forgetPush } from './push';
import { stopUserSync } from './userdata';
import { Icons, Skeleton, cx } from './ui';

interface NavItem {
  to: '/' | '/scanner' | '/fno' | '/news' | '/portfolio' | '/paper' | '/watchlist' | '/alerts' | '/people' | '/settings';
  label: string;
  icon: React.JSX.Element;
  admin?: boolean;
}
const GROUPS: { title: string; items: NavItem[] }[] = [
  { title: 'Markets', items: [
    { to: '/', label: 'Dashboard', icon: Icons.desk },
    { to: '/scanner', label: 'Scanner', icon: Icons.scanner },
    { to: '/fno', label: 'F&O', icon: Icons.fno },
    { to: '/news', label: 'News', icon: Icons.news },
  ] },
  { title: 'My desk', items: [
    { to: '/portfolio', label: 'Portfolio', icon: Icons.portfolio },
    { to: '/paper', label: 'Paper trades', icon: Icons.paper },
    { to: '/watchlist', label: 'Watchlist', icon: Icons.watch },
    { to: '/alerts', label: 'Alerts', icon: Icons.alerts },
  ] },
  { title: 'Account', items: [
    { to: '/people', label: 'People', icon: Icons.people, admin: true },
    { to: '/settings', label: 'Settings', icon: Icons.settings },
  ] },
];
const MOBILE: NavItem['to'][] = ['/', '/scanner', '/fno', '/portfolio'];

const linkCls = 'text-muted hover:bg-surface2 hover:text-fg [&.active]:bg-accent/10 [&.active]:text-fg';

function NavList({ onNavigate, large }: { onNavigate?: () => void; large?: boolean }) {
  const admin = useIsAdmin();
  return (
    <nav aria-label="Primary" className="space-y-5">
      {GROUPS.map((g) => (
        <div key={g.title}>
          <div className="label mb-1.5 px-3 !text-[10px]">{g.title}</div>
          <div className="flex flex-col gap-0.5">
            {g.items.filter((n) => !n.admin || admin).map((n) => (
              <Link key={n.to} to={n.to} onClick={onNavigate} activeOptions={{ exact: n.to === '/' }} className={cx('flex items-center gap-3 rounded-lg px-3 font-medium transition-colors', large ? 'min-h-11 text-base' : 'min-h-9 text-sm', linkCls)}>{n.icon}{n.label}</Link>
            ))}
          </div>
        </div>
      ))}
    </nav>
  );
}

/** Jump to any scanned stock by symbol or name (press / to focus). */
function GlobalSearch() {
  const snap = useSnapshot();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === '/' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement)) {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, []);
  const hits = useMemo(() => {
    const s = q.trim().toUpperCase();
    const rows = snap.data?.rows ?? [];
    if (!s) return [];
    return [...rows.filter((r) => r.sym.startsWith(s)), ...rows.filter((r) => !r.sym.startsWith(s) && r.name.toUpperCase().includes(s))].slice(0, 8);
  }, [q, snap.data]);
  const go = (key: string) => {
    setQ('');
    setOpen(false);
    ref.current?.blur();
    void navigate({ to: '/stock/$key', params: { key } });
  };
  return (
    <div className="relative w-full max-w-md">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted">{Icons.search}</span>
      <input ref={ref} value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); setHi(0); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(hits.length - 1, h + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
          else if (e.key === 'Enter' && hits[hi]) go(hits[hi]!.key);
          else if (e.key === 'Escape') ref.current?.blur();
        }}
        placeholder="Search stocks" aria-label="Search stocks"
        className="h-9 w-full rounded-lg border border-line bg-surface2 pl-9 pr-10 text-sm outline-none placeholder:text-muted focus:border-accent" />
      <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-line px-1.5 text-[10px] text-muted sm:block">/</kbd>
      {open && hits.length > 0 && (
        <ul className="absolute z-40 mt-1 w-full overflow-hidden rounded-lg border border-line bg-surface shadow-2xl">
          {hits.map((r, i) => (
            <li key={r.key}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => go(r.key)} className={cx('flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm', i === hi ? 'bg-surface2' : 'hover:bg-surface2')}>
                <span className="min-w-0 truncate"><b>{r.sym}</b> <span className="text-muted">{r.name}</span></span>
                <span className="num shrink-0 text-xs text-muted">{r.ex}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function UserMenu() {
  const profile = useSession((s) => s.profile);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  if (!profile) return null;
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label="Account menu" className="flex items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-surface2">
        <span className="grid size-8 place-items-center rounded-full bg-accent/15 text-xs font-bold text-accent">{initials(profile.display_name)}</span>
        <span className="hidden text-left text-sm leading-tight xl:block"><span className="block font-medium">{profile.display_name}</span><span className="block text-[11px] text-muted">{profile.role === 'admin' ? 'Admin' : 'Member'}</span></span>
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-56 overflow-hidden rounded-lg border border-line bg-surface shadow-2xl">
          <div className="border-b border-line px-3 py-2.5 text-sm"><div className="font-semibold">{profile.display_name}</div><div className="text-xs text-muted">{profile.role === 'admin' ? 'Admin' : 'Member'}</div></div>
          <Link to="/settings" onClick={() => setOpen(false)} className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-surface2">{Icons.settings}Settings</Link>
          <button type="button" onClick={async () => { setOpen(false); await forgetPush(); stopUserSync(true); await signOut(); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-bear hover:bg-surface2">{Icons.logout}Sign out</button>
        </div>
      )}
    </div>
  );
}

function ViewAsBanner() {
  const viewAs = useSession((s) => s.viewAs);
  const set = useSession((s) => s.setViewAs);
  if (!viewAs) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b border-warn/40 bg-warn/10 px-4 py-2 text-sm">
      <span className="flex items-center gap-2">{Icons.eye}Viewing <b>{viewAs.name}</b>: Portfolio, Paper trades, Watchlist and Alerts show their data, read only.</span>
      <button type="button" onClick={() => set(null)} className="rounded-md border border-line bg-surface px-2.5 py-1 text-xs font-semibold">Back to my data</button>
    </div>
  );
}

function MarketPill() {
  const m = useMarket();
  return (
    <span className="hidden items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs font-medium text-muted md:inline-flex">
      <span aria-hidden className={cx('size-1.5 rounded-full', m.known ? (m.open ? 'bg-bull' : 'bg-muted') : 'bg-warn')} />
      {m.known ? (m.open ? 'Market open' : 'Market closed') : 'Checking market'}
    </span>
  );
}

function ThemeButton() {
  const theme = useUI((s) => s.settings.theme);
  const setSettings = useUI((s) => s.setSettings);
  return <button type="button" onClick={() => setSettings({ theme: theme === 'dark' ? 'light' : 'dark' })} aria-label="Toggle theme" className="grid size-10 place-items-center rounded-lg text-muted hover:bg-surface2 hover:text-fg">{theme === 'dark' ? Icons.sun : Icons.moon}</button>;
}

/** Slide-in menu for phones and tablets: every page, the theme, and sign-out. Locks page scroll while open. */
function Drawer({ onClose }: { onClose: () => void }) {
  const profile = useSession((s) => s.profile);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
      <div className="absolute inset-0 bg-black/70" onClick={onClose} />
      <div className="relative flex h-full w-[84%] max-w-80 flex-col border-r border-line bg-surface pt-[env(safe-area-inset-top)]">
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-line px-4">
          <span className="flex items-center gap-2.5"><img src="/favicon.svg" alt="" className="size-7 rounded-lg" /><span className="font-semibold">Ichimoku Desk</span></span>
          <button type="button" onClick={onClose} aria-label="Close menu" className="grid size-10 place-items-center rounded-lg text-muted hover:bg-surface2">{Icons.close}</button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-3 py-4"><NavList onNavigate={onClose} large /></div>
        <div className="shrink-0 space-y-3 border-t border-line px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
          <div className="flex items-center justify-between">
            <span className="text-sm text-muted">{profile ? <><b className="font-semibold text-fg">{profile.display_name}</b> · {profile.role === 'admin' ? 'Admin' : 'Member'}</> : 'Theme'}</span>
            <div className="flex items-center gap-1"><AdminOnly><ModeBadge /></AdminOnly><ThemeButton /></div>
          </div>
          <InstallButton className="w-full justify-center !min-h-11 text-sm" />
          {profile && <button type="button" onClick={async () => { onClose(); await forgetPush(); stopUserSync(true); await signOut(); }} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-line text-sm font-semibold text-bear">{Icons.logout}Sign out</button>}
          <p className="text-[11px] leading-snug text-muted">Decision support only. You confirm every trade. Not investment advice.</p>
        </div>
      </div>
    </div>
  );
}

function Shell() {
  const theme = useUI((s) => s.settings.theme);
  const ready = useSession((s) => s.ready);
  const session = useSession((s) => s.session);
  const [drawer, setDrawer] = useState(false);
  const path = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => {
    setDrawer(false);
    // A new page starts at the top (the page scrolls inside #app-scroll, not the window).
    document.getElementById('app-scroll')?.scrollTo({ top: 0 });
  }, [path]);
  useEffect(() => {
    document.documentElement.classList.toggle('light', theme === 'light');
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'light' ? '#f5f6f8' : '#000000');
  }, [theme]);
  if (!ready) return <div className="grid min-h-dvh place-items-center"><Skeleton className="h-10 w-40" /></div>;
  if (!session) return <Login />;
  const all = GROUPS.flatMap((g) => g.items);
  // The shell is exactly one screen tall: header and the phone's bottom bar never move, only <main> scrolls.
  return (
    <div className="flex h-dvh overflow-hidden">
      <aside className="hidden h-full w-60 shrink-0 flex-col border-r border-line bg-surface lg:flex" aria-label="Sidebar">
        <Link to="/" className="flex h-14 items-center gap-2.5 border-b border-line px-5">
          <img src="/favicon.svg" alt="" className="size-7 rounded-lg" />
          <span className="font-semibold tracking-tight">Ichimoku Desk</span>
        </Link>
        <div className="flex-1 overflow-y-auto px-3 py-4"><NavList /></div>
        <div className="space-y-2 border-t border-line px-4 py-3">
          <AdminOnly><ModeBadge /></AdminOnly>
          <p className="text-[11px] leading-snug text-muted">Decision support only. You confirm every trade. Not investment advice.</p>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="shrink-0 bg-bg pt-[env(safe-area-inset-top)]">
          <header className="flex h-14 items-center gap-2 border-b border-line px-2 sm:gap-3 sm:px-5">
            <button type="button" onClick={() => setDrawer(true)} aria-label="Open menu" className="grid size-10 shrink-0 place-items-center rounded-lg text-fg hover:bg-surface2 lg:hidden">{Icons.menu}</button>
            <GlobalSearch />
            <div className="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-1.5">
              <PopOutButton />
              <MarketPill />
              <span className="hidden sm:block"><ThemeButton /></span>
              <InstallButton className="hidden sm:inline-flex" />
              <Bell />
              <UserMenu />
            </div>
          </header>
          <IndexStrip />
        </div>
        <ViewAsBanner />
        <AdminOnly><ReconnectBanner /></AdminOnly>
        <DataBanner />
        <main id="app-scroll" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto w-full max-w-[1400px] px-3 py-4 sm:px-6 sm:py-6"><Outlet /></div>
        </main>
        <AlertEngine />
        <FloatingPortfolio />
        <InstallPrompt ready={!!session} />
        <PushPrompt ready={!!session} />
        <nav aria-label="Primary mobile" className="grid shrink-0 grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden">
          {MOBILE.map((to) => {
            const n = all.find((x) => x.to === to)!;
            return <Link key={to} to={to} activeOptions={{ exact: to === '/' }} className="flex min-h-14 flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted [&.active]:text-accent">{n.icon}{n.label === 'Paper trades' ? 'Paper' : n.label}</Link>;
          })}
          <button type="button" onClick={() => setDrawer(true)} className="flex min-h-14 flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted">{Icons.menu}More</button>
        </nav>
      </div>

      {drawer && <Drawer onClose={() => setDrawer(false)} />}
    </div>
  );
}

const root = createRootRoute({ component: Shell });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const page = <const P extends string>(path: P, component: any) => createRoute({ getParentRoute: () => root, path, component });
const Desk = lazyRouteComponent(() => import('./Desk'), 'Desk');
const Scanner = lazyRouteComponent(() => import('./Scanner'), 'Scanner');
const Fno = lazyRouteComponent(() => import('./Fno'), 'Fno');
const Stock = lazyRouteComponent(() => import('./Stock'), 'Stock');
const Settings = lazyRouteComponent(() => import('./Settings'), 'Settings');
const News = lazyRouteComponent(() => import('./News'), 'News');
const Portfolio = lazyRouteComponent(() => import('./Book'), 'Portfolio');
const Paper = lazyRouteComponent(() => import('./Book'), 'Paper');
const Watchlist = lazyRouteComponent(() => import('./MyLists'), 'Watchlist');
const AlertsPage = lazyRouteComponent(() => import('./MyLists'), 'AlertsPage');
const People = lazyRouteComponent(() => import('./People'), 'People');

const routeTree = root.addChildren([
  page('/', Desk),
  page('/scanner', Scanner),
  page('/fno', Fno),
  page('/stock/$key', Stock),
  page('/settings', Settings),
  page('/news', News),
  page('/portfolio', Portfolio),
  page('/paper', Paper),
  page('/watchlist', Watchlist),
  page('/alerts', AlertsPage),
  page('/people', People),
]);

export const router = createRouter({ routeTree });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
