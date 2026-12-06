import { Link, Outlet, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';

interface Health {
  ok: boolean;
  mode: 'live' | 'demo';
}

function useHealth() {
  return useQuery<Health>({
    queryKey: ['health'],
    queryFn: async () => {
      const r = await fetch('/api/health', { cache: 'no-store' });
      if (!r.ok) throw new Error(`health ${r.status}`);
      return r.json();
    },
    refetchInterval: 60_000,
  });
}

function ModeBadge() {
  const { data, isError, refetch } = useHealth();
  if (isError)
    return (
      <button onClick={() => refetch()} className="min-h-11 rounded px-3 text-sm text-warn underline">
        ⚠ Backend unreachable — retry
      </button>
    );
  if (!data) return <span className="text-sm text-zinc-500">Checking…</span>;
  return data.mode === 'demo' ? (
    <span className="rounded border border-warn px-2 py-1 text-xs font-semibold text-warn">DEMO DATA — not live</span>
  ) : (
    <span className="rounded border border-bull px-2 py-1 text-xs font-semibold text-bull">LIVE MODE</span>
  );
}

const tabs = [
  { to: '/', label: 'Desk' },
  { to: '/scanner', label: 'Scanner' },
  { to: '/lab', label: 'Lab' },
  { to: '/portfolio', label: 'Portfolio' },
  { to: '/settings', label: 'Settings' },
] as const;

function Shell() {
  return (
    <div className="mx-auto flex min-h-screen max-w-6xl flex-col pb-16 sm:pb-0">
      <header className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4 py-3">
        <h1 className="text-lg font-semibold">Ichimoku Scanner</h1>
        <ModeBadge />
      </header>
      <nav aria-label="Primary" className="fixed inset-x-0 bottom-0 z-10 flex border-t border-zinc-800 bg-black sm:static sm:justify-start sm:border-b sm:border-t-0">
        {tabs.map((t) => (
          <Link
            key={t.to}
            to={t.to}
            className="flex min-h-11 flex-1 items-center justify-center px-3 text-sm text-zinc-400 sm:flex-none [&.active]:font-semibold [&.active]:text-zinc-100"
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <main className="flex-1 px-4 py-4">
        <Outlet />
      </main>
    </div>
  );
}

const Placeholder = ({ title, note }: { title: string; note: string }) => (
  <section aria-labelledby="t">
    <h2 id="t" className="text-xl font-semibold">{title}</h2>
    <p className="mt-2 text-zinc-400">{note}</p>
  </section>
);

const root = createRootRoute({ component: Shell });
const route = <const P extends string>(path: P, title: string, note: string) =>
  createRoute({ getParentRoute: () => root, path, component: () => <Placeholder title={title} note={note} /> });

const routeTree = root.addChildren([
  route('/', "Today's Desk", 'No qualifying trade today. (Scanner and Trade Plan engine arrive in later phases; nothing is shown until real or clearly-labelled demo data exists.)'),
  route('/scanner', 'Scanner', 'Coming in phase 4.'),
  route('/lab', 'Strategy lab', 'Coming in phase 5.'),
  route('/portfolio', 'Portfolio & Journal', 'Coming in phase 7.'),
  route('/settings', 'Settings', 'Coming in phase 7.'),
]);

export const router = createRouter({ routeTree });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
