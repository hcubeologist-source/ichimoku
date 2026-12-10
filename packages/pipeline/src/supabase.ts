/**
 * Minimal Supabase REST (PostgREST) client for the alerts job: plain fetch, no SDK.
 * Uses the project's secret key, which bypasses row-level security, so it must only run server-side (GitHub Actions).
 * - New secret keys (`sb_secret_...`) go in the `apikey` header only (they are not JWTs).
 * - A legacy `service_role` JWT goes in both `apikey` and `Authorization: Bearer`.
 */

export const DEFAULT_SUPABASE_URL = 'https://rqdpsnheptkbuixddcgx.supabase.co';
/** Supabase caps a response at 1000 rows by default; pages are read until a short one. */
const PAGE = 1000;
const CHUNK = 500;

export function authHeaders(key: string): Record<string, string> {
  const jwt = /^eyJ[\w-]*\.[\w-]+\.[\w-]+$/.test(key);
  return jwt ? { apikey: key, authorization: `Bearer ${key}` } : { apikey: key };
}

export interface SupabaseOptions {
  url: string;
  key: string;
  fetch?: typeof fetch;
}

export class Supabase {
  private readonly base: string;
  private readonly headers: Record<string, string>;
  private readonly f: typeof fetch;

  constructor(o: SupabaseOptions) {
    this.base = `${o.url.replace(/\/$/, '')}/rest/v1/`;
    this.headers = { ...authHeaders(o.key), 'content-type': 'application/json', accept: 'application/json' };
    this.f = o.fetch ?? fetch;
  }

  private async call(method: string, table: string, params: Record<string, string>, body?: unknown, prefer?: string): Promise<unknown> {
    const qs = new URLSearchParams(params).toString();
    const r = await this.f(`${this.base}${table}${qs ? `?${qs}` : ''}`, {
      method,
      headers: { ...this.headers, ...(prefer ? { prefer } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`supabase ${method} ${table}: ${r.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  }

  /** Every row of a table (paged), ordered so pages do not overlap. */
  async selectAll<T>(table: string, select: string, order: string, filters: Record<string, string> = {}): Promise<T[]> {
    const out: T[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = (await this.call('GET', table, { select, order, ...filters, limit: String(PAGE), offset: String(offset) })) as T[];
      out.push(...page);
      if (page.length < PAGE) return out;
    }
  }

  /** Insert, skipping rows that hit the unique constraint; returns only the rows actually inserted. */
  async insertNew<T>(table: string, rows: readonly object[], onConflict: string, select: string): Promise<T[]> {
    const out: T[] = [];
    for (let i = 0; i < rows.length; i += CHUNK) {
      const r = (await this.call('POST', table, { on_conflict: onConflict, select }, rows.slice(i, i + CHUNK), 'resolution=ignore-duplicates,return=representation')) as T[] | null;
      out.push(...(r ?? []));
    }
    return out;
  }

  async upsert(table: string, rows: readonly object[], onConflict: string): Promise<void> {
    for (let i = 0; i < rows.length; i += CHUNK) await this.call('POST', table, { on_conflict: onConflict }, rows.slice(i, i + CHUNK), 'resolution=merge-duplicates,return=minimal');
  }

  async update(table: string, filters: Record<string, string>, patch: object): Promise<void> {
    await this.call('PATCH', table, filters, patch, 'return=minimal');
  }

  async remove(table: string, filters: Record<string, string>): Promise<void> {
    await this.call('DELETE', table, filters, undefined, 'return=minimal');
  }
}

/** PostgREST `in` filter value. */
export const inList = (ids: readonly string[]) => `in.(${ids.map((s) => `"${s.replace(/"/g, '')}"`).join(',')})`;
