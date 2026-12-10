import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { router } from './router';
import './index.css';
import { startAuth, useSession } from './supabase';
import { startUserSync, stopUserSync } from './userdata';
import { refreshPush } from './push';

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: 1 } } });

// The project's pages.dev address keeps separate browser storage (and sign-in) from the custom domain: send people
// to the custom domain.
const CANONICAL = (import.meta.env.VITE_CANONICAL_HOST as string | undefined) ?? 'ichimoku.hcubist.com';
if (/^[a-z0-9-]+\.pages\.dev$/i.test(location.hostname) && CANONICAL && location.hostname !== CANONICAL) location.replace(`https://${CANONICAL}${location.pathname}${location.search}`);

startAuth();
// Load the signed-in person's watchlist and alert settings; forget them (and cached queries) on sign-out.
let current: string | null = null;
useSession.subscribe((s) => {
  const uid = s.session?.user.id ?? null;
  if (uid === current) return;
  current = uid;
  queryClient.removeQueries({ predicate: (q) => ['trades', 'watchlist', 'notifications', 'admin-people'].includes(String(q.queryKey[0])) });
  if (uid) {
    void startUserSync(uid);
    void refreshPush();
  } else stopUserSync(true);
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
