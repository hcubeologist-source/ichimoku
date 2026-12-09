/**
 * Web Push with WebCrypto only (no Node-only dependencies): runs in Node 20+, Cloudflare Workers and browsers.
 * - Payload encryption: RFC 8291 (Message Encryption for Web Push) with the aes128gcm content coding (RFC 8188).
 * - Sender identity: RFC 8292 VAPID, an ES256 JWT signed with the server's P-256 key.
 * Keys are base64url: the public key is the 65-byte uncompressed point, the private key the 32-byte scalar `d`.
 */

export interface PushSubscriptionJSON {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  /** "mailto:..." or an https URL the push service can contact. */
  subject: string;
}

const encoder = new TextEncoder();
/** UTF-8 bytes on a plain ArrayBuffer (WebCrypto typings differ between DOM and Workers). */
const enc = { encode: (s: string) => { const b = encoder.encode(s); const out = new Uint8Array(new ArrayBuffer(b.length)); out.set(b); return out; } };
const subtle = () => crypto.subtle;

export function b64u(bytes: Uint8Array | ArrayBuffer): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64u(s: string): Uint8Array<ArrayBuffer> {
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(parts.reduce((n, p) => n + p.length, 0)));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

async function hmac(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const k = await subtle().importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle().sign('HMAC', k, data));
}
/** HKDF with one output block (<= 32 bytes), as RFC 8291 uses it. */
async function hkdf(salt: Uint8Array<ArrayBuffer>, ikm: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, len: number) {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, concat(info, new Uint8Array([1])))).slice(0, len);
}

function privateJwk(publicKey: string, privateKey: string): JsonWebKey {
  const pub = fromB64u(publicKey);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error('VAPID public key must be a 65-byte uncompressed P-256 point');
  return { kty: 'EC', crv: 'P-256', d: privateKey, x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), ext: true };
}

/** A new VAPID key pair (run once: `node tools/gen-vapid.mjs`). */
export async function generateVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const kp = (await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const raw = new Uint8Array(await subtle().exportKey('raw', kp.publicKey));
  const jwk = await subtle().exportKey('jwk', kp.privateKey);
  return { publicKey: b64u(raw), privateKey: jwk.d! };
}

/** The `Authorization: vapid t=..., k=...` header for one push service origin. Valid 12 h. */
export async function vapidAuth(endpoint: string, v: VapidKeys, now = Date.now()): Promise<string> {
  const aud = new URL(endpoint).origin;
  const header = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: v.subject })));
  const key = await subtle().importKey('jwk', privateJwk(v.publicKey, v.privateKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  // WebCrypto's ECDSA signature is already the raw r||s form that JWS ES256 requires.
  const sig = new Uint8Array(await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${claims}`)));
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${v.publicKey}`;
}

/**
 * Encrypt a payload for one subscription (RFC 8291, single aes128gcm record).
 * `salt` and `ephemeral` are injectable for tests only.
 */
export async function encryptPayload(
  sub: PushSubscriptionJSON,
  payload: Uint8Array<ArrayBuffer>,
  test?: { salt: Uint8Array<ArrayBuffer>; ephemeral: CryptoKeyPair },
): Promise<Uint8Array<ArrayBuffer>> {
  const uaPublic = fromB64u(sub.keys.p256dh);
  const authSecret = fromB64u(sub.keys.auth);
  if (uaPublic.length !== 65) throw new Error('bad p256dh');
  if (payload.length > 3800) throw new Error('payload too large');
  const eph = test?.ephemeral ?? ((await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair);
  const asPublic = new Uint8Array(await subtle().exportKey('raw', eph.publicKey));
  const uaKey = await subtle().importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(authSecret, ecdh, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = test?.salt ?? crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await subtle().importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // 0x02 marks the last (only) record; no padding.
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(payload, new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 0x10, 0]); // record size 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, ct);
}

export interface PushMessage {
  title: string;
  body: string;
  /** Same tag as the in-tab alert id, so the system shows one notification for one event. */
  tag: string;
  url: string;
}
export type PushResult = { ok: true } | { ok: false; gone: boolean; status: number };

/** Send one notification. `gone` means the subscription is dead (404/410) and should be deleted. */
export async function sendPush(sub: PushSubscriptionJSON, msg: PushMessage, v: VapidKeys, fetchImpl: typeof fetch = fetch): Promise<PushResult> {
  const body = await encryptPayload(sub, enc.encode(JSON.stringify(msg)));
  const r = await fetchImpl(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: await vapidAuth(sub.endpoint, v), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '3600', Urgency: 'high', Topic: msg.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) },
    body,
  });
  if (r.ok) return { ok: true };
  return { ok: false, gone: r.status === 404 || r.status === 410, status: r.status };
}

/** Basic shape check for subscriptions received from browsers. */
export function validSubscription(x: unknown): x is PushSubscriptionJSON {
  const s = x as PushSubscriptionJSON;
  return !!s && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && s.endpoint.length < 1000 && !!s.keys
    && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string' && s.keys.p256dh.length < 200 && s.keys.auth.length < 100;
}
