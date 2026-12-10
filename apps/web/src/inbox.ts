import { useMemo } from 'react';
import { useAlerts } from './alerts';
import { useNotifications, type NotificationRow } from './userdata';
import { useUI } from './store';

export interface InboxItem {
  id: string;
  dbId?: number;
  key: string | null;
  sym: string | null;
  kind: string;
  severity: NotificationRow['severity'];
  relevance: number;
  title: string;
  body: string;
  action: string | null;
  at: number;
  read: boolean;
}

/** Server notifications merged with this tab's alerts (same ids collapse into one), minus anything older than the last "Clear all". */
export function useInbox(): InboxItem[] {
  const n = useNotifications();
  const local = useAlerts((s) => s.items);
  const clearedAt = useUI((s) => s.alertPrefs.clearedAt ?? 0);
  return useMemo(() => {
    const out = new Map<string, InboxItem>();
    for (const a of local) {
      const sev: InboxItem['severity'] = a.severity ?? (a.tone === 'bear' ? 'warning' : a.tone === 'bull' ? 'positive' : 'info');
      out.set(a.id, { id: a.id, key: a.key, sym: a.sym, kind: a.kind, severity: sev, relevance: a.relevance ?? 40, title: a.title, body: a.text, action: a.action ?? null, at: a.ts, read: a.read });
    }
    for (const r of n.data ?? []) out.set(r.dedupe_key, { id: r.dedupe_key, dbId: r.id, key: r.instrument_key, sym: r.symbol, kind: r.kind, severity: r.severity, relevance: r.relevance, title: r.title, body: r.body, action: r.action, at: Date.parse(r.created_at), read: !!r.read_at || !!out.get(r.dedupe_key)?.read });
    return [...out.values()].filter((i) => i.at > clearedAt).sort((a, b) => b.at - a.at);
  }, [n.data, local, clearedAt]);
}


/**
 * "Clear all": hides every alert up to now. The time is saved with the person's other alert settings, so every device
 * signed in as them hides the same alerts. Nothing is deleted on the server (its dedupe stops a cleared alert from
 * being announced again the same day); this device's own list is emptied too.
 */
export function useClearAlerts() {
  const set = useUI((s) => s.setAlertPrefs);
  const clearLocal = useAlerts((s) => s.clear);
  return () => {
    clearLocal();
    set({ clearedAt: Date.now() });
  };
}
