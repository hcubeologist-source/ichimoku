/* global Buffer, crypto */
// Prints a new VAPID key pair for push notifications. Run once: node tools/gen-vapid.mjs
// VAPID_PUBLIC_KEY goes to Cloudflare Pages (variable) and GitHub Actions (secret); VAPID_PRIVATE_KEY only to GitHub.
const b64u = (b) => Buffer.from(b).toString('base64url');
const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
console.log(`VAPID_PUBLIC_KEY=${b64u(pub)}`);
console.log(`VAPID_PRIVATE_KEY=${jwk.d}`);
