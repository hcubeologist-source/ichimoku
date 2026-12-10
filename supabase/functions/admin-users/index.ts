// People management for the admin: list, create (name + password, optional email), rename, reset password,
// deactivate / reactivate, change role. The caller must be signed in as an active admin.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const secretKey = (() => {
  try {
    return JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}').default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  } catch {
    return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  }
})()!;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store' } });

const admin = createClient(URL_, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });

const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'member';
const validPassword = (p: unknown): p is string => typeof p === 'string' && p.length >= 8 && p.length <= 72;
const validName = (n: unknown): n is string => typeof n === 'string' && n.trim().length >= 2 && n.trim().length <= 60;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'not_signed_in' }, 401);
  const { data: who, error: whoErr } = await admin.auth.getUser(token);
  if (whoErr || !who.user) return json({ error: 'not_signed_in' }, 401);
  const { data: me } = await admin.from('profiles').select('role, active').eq('id', who.user.id).maybeSingle();
  if (!me || me.role !== 'admin' || !me.active) return json({ error: 'admin_only' }, 403);

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = body.action;

  if (action === 'list') {
    const { data: people, error } = await admin.from('profiles').select('id, display_name, email, role, active, created_at').order('created_at');
    if (error) return json({ error: 'list_failed' }, 500);
    const { data: users } = await admin.auth.admin.listUsers({ perPage: 200 });
    const last = new Map((users?.users ?? []).map((u) => [u.id, u.last_sign_in_at ?? null]));
    const { data: roster } = await admin.from('roster').select('email, display_name, role');
    const have = new Set(people.map((p) => p.email.toLowerCase()));
    return json({
      people: people.map((p) => ({ id: p.id, name: p.display_name, email: p.email, role: p.role, active: p.active, createdAt: p.created_at, lastSignIn: last.get(p.id) ?? null })),
      pending: (roster ?? []).filter((r) => !have.has(r.email.toLowerCase())).map((r) => ({ name: r.display_name, email: r.email, role: r.role })),
    });
  }

  if (action === 'create') {
    if (!validName(body.name)) return json({ error: 'name_invalid' }, 400);
    if (!validPassword(body.password)) return json({ error: 'password_invalid', detail: 'Use 8 to 72 characters.' }, 400);
    const name = body.name.trim();
    const email = typeof body.email === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.email.trim()) ? body.email.trim().toLowerCase() : `${slug(name)}@members.ichimoku.invalid`;
    const role = body.role === 'admin' ? 'admin' : 'member';
    const { data: dup } = await admin.from('profiles').select('id').ilike('display_name', name).maybeSingle();
    if (dup) return json({ error: 'name_taken' }, 409);
    const { data, error } = await admin.auth.admin.createUser({ email, password: body.password, email_confirm: true, app_metadata: { display_name: name, role } });
    if (error || !data.user) return json({ error: 'create_failed', detail: error?.message }, 400);
    // The roster may carry a different spelling: the admin's choice wins.
    await admin.from('profiles').update({ display_name: name, role }).eq('id', data.user.id);
    return json({ ok: true, id: data.user.id });
  }

  if (action === 'update') {
    const id = typeof body.id === 'string' ? body.id : '';
    if (!id) return json({ error: 'id_missing' }, 400);
    if (id === who.user.id && (body.active === false || body.role === 'member')) return json({ error: 'cannot_demote_self' }, 400);
    const patch: Record<string, unknown> = {};
    if (body.name !== undefined) {
      if (!validName(body.name)) return json({ error: 'name_invalid' }, 400);
      patch.display_name = body.name.trim();
    }
    if (body.role === 'admin' || body.role === 'member') patch.role = body.role;
    if (typeof body.active === 'boolean') patch.active = body.active;
    if (body.password !== undefined) {
      if (!validPassword(body.password)) return json({ error: 'password_invalid', detail: 'Use 8 to 72 characters.' }, 400);
      const { error } = await admin.auth.admin.updateUserById(id, { password: body.password });
      if (error) return json({ error: 'password_failed', detail: error.message }, 400);
    }
    if (typeof body.active === 'boolean') {
      // A deactivated person cannot sign in or refresh a session.
      await admin.auth.admin.updateUserById(id, { ban_duration: body.active ? 'none' : '876000h' });
    }
    if (Object.keys(patch).length) {
      const { error } = await admin.from('profiles').update(patch).eq('id', id);
      if (error) return json({ error: error.code === '23505' ? 'name_taken' : 'update_failed' }, 400);
    }
    return json({ ok: true });
  }

  return json({ error: 'unknown_action' }, 400);
});
