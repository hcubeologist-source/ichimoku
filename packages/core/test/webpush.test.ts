import { describe, expect, it, vi } from 'vitest';
import { b64u, encryptPayload, fromB64u, generateVapidKeys, sendPush, validSubscription, vapidAuth } from '../src/webpush';

const subtle = crypto.subtle;
const te = (s: string): Uint8Array<ArrayBuffer> => new Uint8Array(new TextEncoder().encode(s));
type B = Uint8Array<ArrayBuffer>;
const cat = (...p: Uint8Array[]): B => {
  const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let i = 0;
  for (const x of p) {
    o.set(x, i);
    i += x.length;
  }
  return o;
};
const hmac = async (k: B, d: B): Promise<B> => new Uint8Array(await subtle.sign('HMAC', await subtle.importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), d));
const hkdf = async (salt: B, ikm: B, info: B, n: number) => (await hmac(await hmac(salt, ikm), cat(info, new Uint8Array([1])))).slice(0, n);

/** A browser's side: its key pair and auth secret, and RFC 8291 decryption. */
async function receiver() {
  const kp = (await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const pub = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const sub = { endpoint: 'https://push.example.com/send/abc', keys: { p256dh: b64u(pub), auth: b64u(auth) } };
  const decrypt = async (body: B) => {
    const salt = body.slice(0, 16);
    const rs = new DataView(body.buffer, body.byteOffset).getUint32(16);
    const idlen = body[20]!;
    const asPub = body.slice(21, 21 + idlen);
    const ct = body.slice(21 + idlen);
    const asKey = await subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const ecdh = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, kp.privateKey, 256));
    const ikm = await hkdf(auth, ecdh, cat(te('WebPush: info\0'), pub, asPub), 32);
    const cek = await hkdf(salt, ikm, te('Content-Encoding: aes128gcm\0'), 16);
    const nonce = await hkdf(salt, ikm, te('Content-Encoding: nonce\0'), 12);
    const pt = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), ct));
    return { rs, idlen, delimiter: pt.at(-1), text: new TextDecoder().decode(pt.slice(0, -1)) };
  };
  return { sub, decrypt };
}

describe('web push', () => {
  it('encrypts a payload the subscriber can decrypt (RFC 8291 aes128gcm)', async () => {
    const r = await receiver();
    const body = await encryptPayload(r.sub, te('{"title":"PWL +7.6% today"}'));
    const out = await r.decrypt(body);
    expect(out).toEqual({ rs: 4096, idlen: 65, delimiter: 2, text: '{"title":"PWL +7.6% today"}' });
  });

  it('signs a VAPID JWT the push service can verify', async () => {
    const keys = await generateVapidKeys();
    expect(fromB64u(keys.publicKey)).toHaveLength(65);
    const h = await vapidAuth('https://fcm.googleapis.com/fcm/send/xyz', { ...keys, subject: 'https://ichimoku.example' }, Date.UTC(2026, 11, 9));
    const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h)!;
    expect(k).toBe(keys.publicKey);
    const [hd, cl, sig] = t!.split('.');
    const claims = JSON.parse(new TextDecoder().decode(fromB64u(cl!)));
    expect(claims).toMatchObject({ aud: 'https://fcm.googleapis.com', sub: 'https://ichimoku.example' });
    expect(claims.exp).toBe(Date.UTC(2026, 11, 9) / 1000 + 12 * 3600);
    const pub = await subtle.importKey('raw', fromB64u(keys.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    expect(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, fromB64u(sig!), te(`${hd}.${cl}`))).toBe(true);
  });

  it('sends with the right headers and reports dead subscriptions', async () => {
    const r = await receiver();
    const keys = { ...(await generateVapidKeys()), subject: 'https://x.example' };
    const calls: RequestInit[] = [];
    const ok = vi.fn(async (_u: string | URL | Request, init?: RequestInit) => (calls.push(init!), new Response(null, { status: 201 })));
    expect(await sendPush(r.sub, { title: 'T', body: 'B', tag: 'day:NSE_EQ|X:2026-12-09:+3', url: '/stock/x' }, keys, ok as typeof fetch)).toEqual({ ok: true });
    const hdr = calls[0]!.headers as Record<string, string>;
    expect(hdr['Content-Encoding']).toBe('aes128gcm');
    expect(hdr.Authorization).toMatch(/^vapid t=/);
    expect(JSON.parse((await r.decrypt(calls[0]!.body as B)).text)).toMatchObject({ title: 'T', tag: 'day:NSE_EQ|X:2026-12-09:+3' });
    const gone = (async () => new Response(null, { status: 410 })) as typeof fetch;
    expect(await sendPush(r.sub, { title: 'T', body: 'B', tag: 't', url: '/' }, keys, gone)).toEqual({ ok: false, gone: true, status: 410 });
  });

  it('validates subscription shape', async () => {
    expect(validSubscription((await receiver()).sub)).toBe(true);
    expect(validSubscription({ endpoint: 'http://insecure', keys: { p256dh: 'a', auth: 'b' } })).toBe(false);
    expect(validSubscription({ endpoint: 'https://x' })).toBe(false);
  });
});
