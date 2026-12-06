/** AES-GCM sealing for the Upstox token cookie. Key = TOKEN_ENCRYPTION_KEY (base64, 32 bytes). */

const b64u = {
  enc: (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
};

async function key(secretB64: string) {
  const raw = Uint8Array.from(atob(secretB64), (c) => c.charCodeAt(0));
  if (raw.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function seal(secret: string, data: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(secret), new TextEncoder().encode(JSON.stringify(data)));
  return `${b64u.enc(iv)}.${b64u.enc(ct)}`;
}

export async function unseal<T>(secret: string, sealed: string): Promise<T | null> {
  try {
    const [iv, ct] = sealed.split('.');
    if (!iv || !ct) return null;
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64u.dec(iv) }, await key(secret), b64u.dec(ct));
    return JSON.parse(new TextDecoder().decode(pt)) as T;
  } catch {
    return null; // tampered, wrong key or malformed: treat as no session
  }
}

export const randomState = () => b64u.enc(crypto.getRandomValues(new Uint8Array(24)));

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
