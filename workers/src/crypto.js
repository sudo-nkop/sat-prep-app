// Password hashing and token helpers, Web Crypto only (works in Workers and Node 20+).
// Hash format is the one server/app.py writes and reads:
//   pbkdf2_sha256$<iterations>$<salt base64>$<hash base64>
// with a 16-byte salt and a 32-byte PBKDF2-HMAC-SHA256 output.

export const WEBCRYPTO_MAX_ITERATIONS = 100_000; // Workers rejects PBKDF2 above this
const enc = new TextEncoder();

export function b64encode(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function b64decode(str) {
  // Python's b64decode(validate=False) skips characters outside the alphabet.
  let s = String(str).replace(/[^A-Za-z0-9+/]/g, '');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function b64url(bytes) {
  return b64encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password, iterations, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const dk = await pbkdf2(password, salt, iterations);
  return `pbkdf2_sha256$${iterations}$${b64encode(salt)}$${b64encode(dk)}`;
}

export function parseHash(stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256' || !/^\d+$/.test(parts[1])) return null;
  return { iterations: Number(parts[1]), salt: b64decode(parts[2]), hash: b64decode(parts[3]) };
}

export function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** True if `password` matches. Hashes above 100,000 iterations can't be checked with
 *  Web Crypto; they return false (import-from-mac.mjs warns about them). */
export async function verifyPassword(password, stored) {
  const p = parseHash(stored);
  if (!p || p.iterations < 1 || p.iterations > WEBCRYPTO_MAX_ITERATIONS || !p.hash.length) return false;
  const dk = await pbkdf2(password, p.salt, p.iterations);
  return constantTimeEqual(dk, p.hash);
}

export async function sha256hex(text) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** server/app.py token_digest(): sha256 of the token's ASCII characters (others dropped). */
export function tokenDigest(token) {
  return sha256hex(String(token).replace(/[^\x00-\x7f]/g, ''));
}

export function newToken() {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}
