// Name + password sign-in. People never type an email: the app shows the list of names (GET), the person picks
// theirs and types the password (POST { id, password }). The email behind the name is looked up here, server side,
// so it is never sent to the browser. Returns a normal Supabase session.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const secretKey = (() => {
  try {
    return JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}').default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  } catch {
    return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  }
})()!;
const publishableKey = (() => {
  try {
    return JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') ?? '{}').default ?? Deno.env.get('SUPABASE_ANON_KEY');
  } catch {
    return Deno.env.get('SUPABASE_ANON_KEY');
  }
})()!;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store' } });

const admin = createClient(URL_, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method === 'GET') {
    const { data, error } = await admin.from('profiles').select('id, display_name, role').eq('active', true).order('display_name');
    if (error) return json({ error: 'directory_unavailable' }, 500);
    return json({ people: data.map((p) => ({ id: p.id, name: p.display_name, admin: p.role === 'admin' })) });
  }
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const body = (await req.json().catch(() => null)) as { id?: string; password?: string } | null;
  if (!body?.id || typeof body.password !== 'string' || !body.password) return json({ error: 'missing_fields' }, 400);
  const { data: p } = await admin.from('profiles').select('email, active').eq('id', body.id).maybeSingle();
  // Same answer and timing for "no such person" and "wrong password".
  const fail = async () => {
    await new Promise((r) => setTimeout(r, 600));
    return json({ error: 'invalid_credentials' }, 401);
  };
  if (!p || !p.active) return fail();
  const client = createClient(URL_, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.signInWithPassword({ email: p.email, password: body.password });
  if (error || !data.session) return error?.status === 429 ? json({ error: 'too_many_attempts' }, 429) : fail();
  const s = data.session;
  return json({ access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at });
});
