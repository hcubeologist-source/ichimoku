import { useEffect } from 'react';
import { Link, Outlet, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { ModeBadge, ReconnectBanner } from './components';
import { Desk } from './Desk';
import { Fno } from './Fno';
import { Lab } from './Lab';
import { AlertEngine, Bell } from './Notifications';
import { News } from './News';
import { Portfolio } from './Portfolio';
import { Scanner } from './Scanner';
import { Settings } from './Settings';
import { Stock } from './Stock';
import { useUI } from './store';
import { Icons } from './ui';

const NAV = [
  { to: '/', label: 'Desk', icon: Icons.desk },
  { to: '/scanner', label: 'Scanner', icon: Icons.scanner },
  { to: '/fno', label: 'F&O', icon: Icons.fno },
  { to: '/news', label: 'News', icon: Icons.news },
  { to: '/portfolio', label: 'Paper', icon: Icons.portfolio },
  { to: '/lab', label: 'Lab', icon: Icons.lab },
  { to: '/settings', label: 'Settings', icon: Icons.settings },
] as const;

const linkCls = '[&.active]:bg-surface2 [&.active]:text-fg text-muted hover:text-fg';

function Shell() {
  const theme = useUI((s) => s.settings.theme);
  const setSettings = useUI((s) => s.setSettings);
  useEffect(() => {
    document.documentElement.classList.toggle('light', theme === 'light');
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'light' ? '#f5f5f7' : '#000000');
  }, [theme]);
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[15rem_1fr]">
      <aside className="hidden border-r border-line bg-surface lg:flex lg:flex-col lg:p-4" aria-label="Sidebar">
        <div className="mb-6 flex items-center gap-2 px-2">
          <img src="/favicon.svg" alt="" className="size-8 rounded-lg" />
          <span className="flex-1 font-semibold tracking-tight">Ichimoku</span>
          <Bell align="left" />
        </div>
        <nav aria-label="Primary" className="flex flex-col gap-1">
          {NAV.map((n) => (
            <Link key={n.to} to={n.to} activeOptions={{ exact: n.to === '/' }} className={`flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium ${linkCls}`}>{n.icon}{n.label}</Link>
          ))}
        </nav>
        <div className="mt-auto space-y-3 px-1 pt-6">
          <ModeBadge />
          <button onClick={() => setSettings({ theme: theme === 'dark' ? 'light' : 'dark' })} className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-line px-3 text-sm text-muted hover:text-fg" aria-label="Toggle theme">
            {theme === 'dark' ? Icons.sun : Icons.moon}{theme === 'dark' ? 'Light mode' : 'Dark mode'}
          </button>
          <p className="text-[11px] leading-snug text-muted">Decision support only. You confirm every trade. Not investment advice.</p>
        </div>
      </aside>

      <div className="flex min-w-0 flex-col pb-20 lg:pb-0">
        <header className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-line bg-bg/90 px-4 py-2.5 backdrop-blur lg:hidden">
          <span className="flex items-center gap-2 font-semibold tracking-tight"><img src="/favicon.svg" alt="" className="size-7 rounded-md" />Ichimoku</span>
          <div className="flex items-center gap-1">
            <ModeBadge />
            <Bell />
            <button onClick={() => setSettings({ theme: theme === 'dark' ? 'light' : 'dark' })} aria-label="Toggle theme" className="grid size-11 place-items-center rounded-xl text-muted">{theme === 'dark' ? Icons.sun : Icons.moon}</button>
          </div>
        </header>
        <ReconnectBanner />
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6 sm:py-7"><Outlet /></main>
        <AlertEngine />
      </div>

      <nav aria-label="Primary mobile" className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-7 border-t border-line bg-bg/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
        {NAV.map((n) => (
          <Link key={n.to} to={n.to} activeOptions={{ exact: n.to === '/' }} className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${linkCls} [&.active]:bg-transparent`}>{n.icon}{n.label}</Link>
        ))}
      </nav>
    </div>
  );
}

const root = createRootRoute({ component: Shell });
const page = <const P extends string>(path: P, component: () => React.JSX.Element) => createRoute({ getParentRoute: () => root, path, component });

const routeTree = root.addChildren([
  page('/', Desk),
  page('/scanner', Scanner),
  page('/fno', Fno),
  page('/stock/$key', Stock),
  page('/settings', Settings),
  page('/news', News),
  page('/lab', Lab),
  page('/portfolio', Portfolio),
]);

export const router = createRouter({ routeTree });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
