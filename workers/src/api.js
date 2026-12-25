// Daybreak API on Cloudflare Workers + D1 (all the logic; src/index.js is the entry point).
//
// A drop-in replacement for the /api/* half of server/app.py: same endpoints, bodies,
// status codes, error format ({error, code}), auth, CORS and security headers, so the
// front end only changes `apiBase` in www/config.js. Static files (www/) are served by
// Workers Static Assets (see wrangler.toml), which never reach this code.
//
// When server/app.py changes its API, change this file to match and run `npm test`.

import { WEBCRYPTO_MAX_ITERATIONS, hashPassword, newToken, parseHash, sha256hex, constantTimeEqual,
  tokenDigest, verifyPassword } from './crypto.js';

const APP_NAME = "Conti's Review";
const VERSION = '2.0.0';
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 256;
const MAX_JSON_BYTES = 16 * 1024;
// D1 rejects a row or string over 2,000,000 bytes, so the progress blob must stay under it.
const D1_MAX_VALUE = 2_000_000;
const DEFAULT_MAX_PROGRESS = 1_900_000;
const REPORT_REASONS = ['wrong-answer', 'typo', 'unclear', 'explanation', 'other', 'app-bug'];
const EXCLUDED_SYNC_KEYS = ['sat-app:report-queue', 'sat-app:auth'];
const EXCLUDED_SYNC_PREFIX = 'sat-app:sync-';
const MIN_AGE = 13;
const RESET_TTL = 3600; // seconds a password-reset link works
const MAIL_API_URL = 'https://api.resend.com/emails';
const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,63}$/;
// Entitlements: the same shape as server/app.py (server/API.md, "Entitlements").
//   plan 'free' | 'pass'; earlyAccess bool (no pass reminders); pass null | {until: 'YYYY-MM-DD', kind: 'test-date', orderId}
export const DEFAULT_ENTITLEMENTS = Object.freeze({ plan: 'free', earlyAccess: true, pass: null });
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Stored JSON text -> entitlements with the defaults filled in (bad JSON or a non-object counts as {}). */
export function entitlementsOf(raw) {
  let ent = {};
  try {
    ent = JSON.parse(raw || '{}');
    if (!ent || typeof ent !== 'object' || Array.isArray(ent)) ent = {};
  } catch {
    ent = {};
  }
  return { ...DEFAULT_ENTITLEMENTS, ...ent };
}

/** 'YYYY-MM-DD' that is a real calendar date, else throws. */
export function cleanPassDate(value) {
  const v = String(value ?? '').trim();
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (!DATE_RE.test(v) || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new Error('use a date like 2027-03-06');
  }
  return v;
}

/** Entitlements with a Test-Date Pass through the end of `until` (what a payment webhook will write). */
export function withPass(ent, until, orderId) {
  const day = cleanPassDate(until);
  const order = String(orderId || `manual-${day}`).trim().slice(0, 120);
  return { ...ent, plan: 'pass', pass: { until: day, kind: 'test-date', orderId: order } };
}

/** Entitlements with the pass removed (refund, chargeback, admin revoke). */
export function withoutPass(ent) {
  return { ...ent, plan: 'free', pass: null };
}

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' https:",
  'frame-src https://www.desmos.com',
  "worker-src 'self'",
  "manifest-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Content-Security-Policy': CSP,
};

// ---------------------------------------------------------------- config

export function parseRate(spec, fallback) {
  const m = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(String(spec || ''));
  if (m && +m[1] > 0 && +m[2] > 0) return [+m[1], +m[2]];
  return fallback;
}

function intVar(v, fallback) {
  const n = parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig(env) {
  const origins = String(env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
  const ttlDays = parseFloat(env.TOKEN_TTL_DAYS || '90');
  return {
    allowedOrigins: new Set(origins),
    adminToken: env.ADMIN_TOKEN || '',
    tokenTtl: Math.trunc((Number.isFinite(ttlDays) ? ttlDays : 90) * 86400),
    maxProgress: Math.min(intVar(env.MAX_PROGRESS_BYTES, DEFAULT_MAX_PROGRESS), D1_MAX_VALUE),
    rateLogin: parseRate(env.RATE_LIMIT_LOGIN, [10, 300]),
    rateSignup: parseRate(env.RATE_LIMIT_SIGNUP, [5, 3600]),
    rateReport: parseRate(env.RATE_LIMIT_REPORT, [20, 3600]),
    rateForgot: parseRate(env.RATE_LIMIT_FORGOT, [5, 3600]),
    // Password-reset emails, sent with Resend. Off until all three are set.
    mailKey: env.RESEND_API_KEY || '',
    mailFrom: env.MAIL_FROM || '',
    appUrl: String(env.APP_URL || '').replace(/\/+$/, ''), // never taken from the request
    mailApiUrl: env.MAIL_API_URL || MAIL_API_URL, // tests use a fake one
    // New hashes use this count; a login with a hash at any other count is re-hashed to it.
    // 100,000 is the Web Crypto maximum and what server/app.py uses. Lower it only if
    // signups/logins hit the free plan's CPU limit (see README).
    iterations: Math.max(10_000, Math.min(WEBCRYPTO_MAX_ITERATIONS, intVar(env.PBKDF2_ITERATIONS, WEBCRYPTO_MAX_ITERATIONS))),
  };
}

// ---------------------------------------------------------------- helpers

class ApiError extends Error {
  constructor(status, message, code, headers) {
    super(message);
    this.status = status;
    this.code = code || ({ 400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found',
      409: 'conflict', 411: 'length_required', 413: 'too_large', 429: 'rate_limited' })[status] || 'error';
    this.headers = headers || {};
  }
}

const nowS = () => Math.floor(Date.now() / 1000);
const chars = (s) => Array.from(s); // Python slices and len() count code points
const cut = (s, n) => chars(s).slice(0, n).join('');

/** Python truthiness for JSON values. */
function truthy(v) {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return true;
}

/** Python str() for JSON values. */
function pyStr(v) {
  if (typeof v === 'string') return v;
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (v === null || v === undefined) return 'None';
  if (typeof v === 'number') return String(v);
  return JSON.stringify(v);
}

/** server/app.py _text(): None for null/'' else str(v)[:n]. */
function text(v, n) {
  return v === null || v === undefined || v === '' ? null : cut(pyStr(v), n);
}

/** json.dumps(obj, separators=(',', ':')): compact and ASCII-only, so stored blobs and
 *  their `size` match the Python server byte for byte. */
export function pyDumps(obj) {
  return JSON.stringify(obj).replace(/[\u007f-\uffff]/g, (c) => {
    const code = c.charCodeAt(0);
    return code === 0x7f ? c : '\\u' + code.toString(16).padStart(4, '0');
  });
}

function userJson(row) {
  return { email: row.email, createdAt: row.created_at * 1000, entitlements: entitlementsOf(row.entitlements) };
}

function cleanEmail(data) {
  const email = pyStr(truthy(data.email) ? data.email : '').trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) throw new ApiError(400, 'Enter a valid email address.', 'bad_email');
  return email;
}

function cleanPassword(data) {
  const pw = data.password;
  if (typeof pw !== 'string' || chars(pw).length < MIN_PASSWORD) {
    throw new ApiError(400, `Use a password of at least ${MIN_PASSWORD} characters.`, 'weak_password');
  }
  if (chars(pw).length > MAX_PASSWORD) throw new ApiError(400, 'That password is too long.', 'bad_password');
  return pw;
}

/** `birth` is 'YYYY-MM'. It is checked and never stored. The birthday month itself still counts as
 *  under age, because the day isn't asked. */
function checkAge(data) {
  const m = /^([0-9]{4})-(0[1-9]|1[0-2])$/.exec(typeof data.birth === 'string' ? data.birth : '');
  const now = new Date();
  const months = m ? (now.getUTCFullYear() - m[1]) * 12 + now.getUTCMonth() + 1 - m[2] : -1;
  if (months < 0 || months > 120 * 12) {
    throw new ApiError(400, "Enter your birth month and year. If you don't see those fields, reload the app.", 'bad_birth');
  }
  if (months <= MIN_AGE * 12) {
    throw new ApiError(403, "We can't create an account for you. You can keep practicing without one.", 'too_young');
  }
}

let dummyHash = null;
async function getDummyHash(iterations) {
  // Unknown emails still run a hash, so response time doesn't reveal which emails exist.
  if (!dummyHash || parseHash(dummyHash).iterations !== iterations) {
    dummyHash = await hashPassword(newToken(), iterations);
  }
  return dummyHash;
}

const IPV4 = /^((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/** What a per-client rate limit counts (app.py's rate_key): an IPv4 address, or an IPv6 /64,
 *  since one connection holds a whole /64. Unreadable values all share one limit. */
export function rateKey(ip) {
  const addr = ip.split('%')[0]; // drop a zone id
  if (IPV4.test(addr)) return addr;
  if (!/^[0-9a-f:.]+$/i.test(addr)) return 'unknown';
  let host;
  try {
    host = new URL(`http://[${addr}]`).hostname.slice(1, -1); // parses, lowercases and compresses IPv6
  } catch {
    return 'unknown';
  }
  const [head, tail] = host.split('::').map((part) => (part ? part.split(':') : []));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  const n = groups.map((g) => parseInt(g, 16));
  if (n.slice(0, 5).every((g) => g === 0) && n[5] === 0xffff) return [n[6] >> 8, n[6] & 255, n[7] >> 8, n[7] & 255].join('.');
  return `${new URL(`http://[${groups.slice(0, 4).join(':')}::]`).hostname.slice(1, -1)}/64`;
}

// ---------------------------------------------------------------- request context

class Ctx {
  constructor(request, env, exec, cfg, url) {
    this.request = request;
    this.env = env;
    this.exec = exec;
    this.cfg = cfg;
    this.url = url;
    this.db = env.DB;
  }

  clientIp() {
    // Cloudflare sets this on every request that reaches a Worker.
    return (this.request.headers.get('CF-Connecting-IP') || 'unknown').trim().slice(0, 64);
  }

  bearer() {
    const auth = this.request.headers.get('Authorization') || '';
    return auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  }

  async readJson(limit = MAX_JSON_BYTES) {
    // API.md: chunked bodies get 411. (If an edge proxy re-chunks a body and drops the
    // Transfer-Encoding header, the running cap below still enforces the limit.)
    if (this.request.headers.get('Transfer-Encoding')) throw new ApiError(411, 'Send a Content-Length body, not chunked.');
    const cl = this.request.headers.get('Content-Length');
    if (cl !== null && cl.trim() !== '') {
      if (!/^\d+$/.test(cl.trim())) throw new ApiError(400, 'Bad Content-Length.');
      if (Number(cl) > limit) throw new ApiError(413, `Request body is too large (limit ${limit} bytes).`);
    }
    if (!this.request.body) return {};
    // Read with a running cap: a chunked body has no Content-Length to check up front.
    const reader = this.request.body.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        reader.cancel().catch(() => {});
        throw new ApiError(413, `Request body is too large (limit ${limit} bytes).`);
      }
      parts.push(value);
    }
    if (!size) return {};
    const raw = new Uint8Array(size);
    let off = 0;
    for (const p of parts) {
      raw.set(p, off);
      off += p.byteLength;
    }
    let data;
    try {
      data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch {
      throw new ApiError(400, 'Body must be JSON.');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError(400, 'Body must be a JSON object.');
    return data;
  }

  /** Sliding-window limit (current fixed window plus a weighted share of the previous one),
   *  kept in D1. Throws 429 with Retry-After when over the limit. */
  async rate(bucket, subject, [n, per]) {
    const now = nowS();
    const start = now - (now % per);
    const weight = 1 - (now - start) / per;
    const key = `${bucket}:${subject}:${start}`;
    const prevKey = `${bucket}:${subject}:${start - per}`;
    const row = await this.db.prepare(
      `INSERT INTO rate_limits (key, count, window_end)
         SELECT ?1, 1, ?2 WHERE ?4 * IFNULL((SELECT p.count FROM rate_limits p WHERE p.key = ?5), 0) + 1 <= ?3
       ON CONFLICT(key) DO UPDATE SET count = rate_limits.count + 1
         WHERE ?4 * IFNULL((SELECT p.count FROM rate_limits p WHERE p.key = ?5), 0) + rate_limits.count + 1 <= ?3
       RETURNING count`,
    ).bind(key, start + 2 * per, n, weight, prevKey).first(); // counts, with less and less weight, for another window
    if (Math.random() < 0.02) {
      this.exec.waitUntil(this.db.prepare('DELETE FROM rate_limits WHERE window_end <= ?').bind(now).run());
    }
    if (row) return;
    const counts = await this.db.prepare(
      'SELECT (SELECT count FROM rate_limits WHERE key = ?1) AS cur, (SELECT count FROM rate_limits WHERE key = ?2) AS prev',
    ).bind(key, prevKey).first();
    const cur = counts?.cur || 0;
    const prev = counts?.prev || 0;
    // Seconds until weight * older + newer + 1 <= n, i.e. until one more event fits.
    const wait = Math.max(1, cur >= n
      ? start + per - now + Math.ceil(per * (1 - (n - 1) / cur))
      : Math.ceil(per * (1 - (n - 1 - cur) / Math.max(prev, 1)) - (now - start)));
    throw new ApiError(429, `Too many attempts. Try again in ${wait} seconds.`, null, { 'Retry-After': String(wait) });
  }

  async currentUser(required = true) {
    const token = this.bearer();
    if (token) {
      const digest = await tokenDigest(token);
      const now = nowS();
      const row = await this.db.prepare(
        `SELECT u.id, u.email, u.password_hash, u.created_at, u.last_login_at, u.entitlements,
                s.token_hash
           FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ? AND s.expires_at > ?`,
      ).bind(digest, now).first();
      if (row) {
        // API.md: every authenticated request sets last_used_at (after the response is sent).
        this.exec.waitUntil(this.db.prepare('UPDATE sessions SET last_used_at = ? WHERE token_hash = ?').bind(now, digest).run());
        return row;
      }
    }
    if (required) throw new ApiError(401, 'Log in again to continue.');
    return null;
  }

  async issueToken(userId) {
    const token = newToken();
    const t = nowS();
    await this.db.batch([
      this.db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_used_at) VALUES (?,?,?,?,?)')
        .bind(await tokenDigest(token), userId, t, t + this.cfg.tokenTtl, t),
      this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(t),
    ]);
    return token;
  }
}

// ---------------------------------------------------------------- routes

async function rHealth() {
  return [200, { ok: true, name: APP_NAME, version: VERSION, time: Date.now(), backend: 'workers' }];
}

async function rSignup(c) {
  await c.rate('signup', rateKey(c.clientIp()), c.cfg.rateSignup);
  const data = await c.readJson();
  checkAge(data);
  const email = cleanEmail(data);
  const pw = cleanPassword(data);
  const pwHash = await hashPassword(pw, c.cfg.iterations);
  const row = await c.db.prepare(
    `INSERT INTO users (email, password_hash, created_at, entitlements) VALUES (?,?,?,?)
     ON CONFLICT(email) DO NOTHING RETURNING id, email, created_at, entitlements`,
  ).bind(email, pwHash, nowS(), JSON.stringify(DEFAULT_ENTITLEMENTS)).first();
  if (!row) throw new ApiError(409, 'An account with that email already exists. Log in instead.', 'email_taken');
  const token = await c.issueToken(row.id);
  return [201, { token, user: userJson(row) }];
}

async function rLogin(c) {
  await c.rate('login-ip', rateKey(c.clientIp()), c.cfg.rateLogin);
  const data = await c.readJson();
  const email = pyStr(truthy(data.email) ? data.email : '').trim().toLowerCase();
  // Hashed: a short key whatever was sent, and never the same for two emails.
  await c.rate('login-email', await sha256hex(email), [c.cfg.rateLogin[0] * 2, c.cfg.rateLogin[1]]);
  const pw = cut(typeof data.password === 'string' ? data.password : '', MAX_PASSWORD);
  const row = email ? await c.db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first() : null;
  const ok = await verifyPassword(pw, row ? row.password_hash : await getDummyHash(c.cfg.iterations));
  if (!row || !ok) throw new ApiError(401, "That email and password don't match an account.", 'bad_credentials');
  const stmts = [c.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(nowS(), row.id)];
  if (parseHash(row.password_hash).iterations !== c.cfg.iterations) {
    // PBKDF2_ITERATIONS changed: store the hash at the new count. app.py reads the count
    // from the hash string, so the result still works on the Mac.
    stmts.push(c.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(pw, c.cfg.iterations), row.id));
  }
  await c.db.batch(stmts);
  return [200, { token: await c.issueToken(row.id), user: userJson(row) }];
}

async function rLogout(c) {
  const token = c.bearer();
  if (token) await c.db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await tokenDigest(token)).run();
  return [200, { ok: true }];
}

/** The same words as reset_email() in server/app.py. */
function resetEmail(link) {
  const intro = `Someone asked to reset the password of your ${APP_NAME} account. To choose a new one, open this link:`;
  const outro = "The link works once, for one hour. If you didn't ask for this, ignore this email: your password stays the same.";
  return {
    subject: `Reset your ${APP_NAME} password`,
    text: `${intro}\n\n${link}\n\n${outro}\n`,
    html: `<p>${intro}</p><p><a href="${link}">Choose a new password</a></p><p>${outro}</p>`,
  };
}

/** Runs after the answer is sent, so neither the answer nor its timing says whether an account exists. */
async function sendReset(c, email) {
  try {
    const token = newToken();
    const t = nowS();
    const [, added] = await c.db.batch([
      c.db.prepare('DELETE FROM password_resets WHERE expires_at <= ?').bind(t),
      c.db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) SELECT ?, id, ? FROM users WHERE email = ?')
        .bind(await tokenDigest(token), t + RESET_TTL, email),
    ]);
    if (!added.meta.changes) return;
    // After the #, so the token never reaches a server log or a Referer header.
    const mail = resetEmail(`${c.cfg.appUrl}/index.html#reset=${token}`);
    const res = await fetch(c.cfg.mailApiUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.cfg.mailKey}`, 'Content-Type': 'application/json', 'User-Agent': `${APP_NAME}/${VERSION}` },
      body: JSON.stringify({ from: c.cfg.mailFrom, to: [email], ...mail }),
    });
    if (!res.ok) console.error(`Password reset email failed: HTTP ${res.status}`);
  } catch (e) {
    console.error('Password reset email failed:', e && e.name); // no address and no token in the log
  }
}

async function rForgot(c) {
  await c.rate('forgot-ip', rateKey(c.clientIp()), c.cfg.rateForgot);
  if (!(c.cfg.mailKey && c.cfg.mailFrom && c.cfg.appUrl)) {
    throw new ApiError(503, "Password reset by email isn't available right now.", 'mail_off');
  }
  const email = cleanEmail(await c.readJson());
  // Counted whether or not there is an account, so a 429 says nothing about that either.
  await c.rate('forgot-email', await sha256hex(email), c.cfg.rateForgot);
  c.exec.waitUntil(sendReset(c, email));
  return [200, { ok: true }];
}

async function rReset(c) {
  await c.rate('reset', rateKey(c.clientIp()), c.cfg.rateLogin);
  const data = await c.readJson();
  const digest = await tokenDigest(pyStr(truthy(data.token) ? data.token : ''));
  const bad = () => new ApiError(400, 'This link has expired or was already used. Ask for a new one.', 'bad_token');
  const user = await c.db.prepare(
    'SELECT u.email FROM password_resets p JOIN users u ON u.id = p.user_id WHERE p.token_hash = ? AND p.expires_at > ?',
  ).bind(digest, nowS()).first();
  if (!user) throw bad();
  const pwHash = await hashPassword(cleanPassword(data), c.cfg.iterations);
  // One transaction, and each statement looks the link up again: of two requests with it, one wins.
  const owner = '(SELECT user_id FROM password_resets WHERE token_hash = ? AND expires_at > ?)';
  const t = nowS();
  const [changed] = await c.db.batch([
    c.db.prepare(`UPDATE users SET password_hash = ? WHERE id = ${owner}`).bind(pwHash, digest, t),
    c.db.prepare(`DELETE FROM sessions WHERE user_id = ${owner}`).bind(digest, t),
    c.db.prepare(`DELETE FROM password_resets WHERE user_id = ${owner}`).bind(digest, t),
  ]);
  if (!changed.meta.changes) throw bad();
  return [200, { ok: true, email: user.email }];
}

async function rAccount(c) {
  const user = await c.currentUser();
  const prog = await c.db.prepare('SELECT updated_at, size FROM progress WHERE user_id = ?').bind(user.id).first();
  const out = userJson(user);
  out.progress = prog ? { updatedAt: prog.updated_at, size: prog.size } : null;
  return [200, { user: out }];
}

async function rGetProgress(c) {
  const user = await c.currentUser();
  const row = await c.db.prepare('SELECT data, updated_at FROM progress WHERE user_id = ?').bind(user.id).first();
  if (!row) return [200, { data: null, updatedAt: 0 }];
  return [200, { data: JSON.parse(row.data), updatedAt: row.updated_at }];
}

function toInt(v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === 'string' && /^\s*[+-]?\d+\s*$/.test(v)) return parseInt(v, 10);
  throw new ApiError(400, '"baseUpdatedAt" must be a number.');
}

async function rPutProgress(c) {
  const user = await c.currentUser();
  const body = await c.readJson(c.cfg.maxProgress);
  const data = body.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError(400, '"data" must be an object.');
  const keys = data.keys;
  if (keys !== undefined && keys !== null) {
    if (typeof keys !== 'object' || Array.isArray(keys)) throw new ApiError(400, '"data.keys" must be an object.');
    for (const [k, v] of Object.entries(keys)) {
      if (!k.startsWith('sat-app:') || EXCLUDED_SYNC_KEYS.includes(k) || k.startsWith(EXCLUDED_SYNC_PREFIX)) {
        throw new ApiError(400, `Key '${cut(k, 80)}' is not synced.`);
      }
      if (typeof v !== 'string') throw new ApiError(400, 'Values in "data.keys" must be strings (raw localStorage values).');
    }
  }
  const blob = pyDumps(data);
  if (blob.length > D1_MAX_VALUE - 1024) {
    throw new ApiError(413, `Request body is too large (limit ${c.cfg.maxProgress} bytes).`);
  }
  const base = body.baseUpdatedAt === undefined || body.baseUpdatedAt === null ? null : toInt(truthy(body.baseUpdatedAt) ? body.baseUpdatedAt : 0);
  const stale = () => new ApiError(409, 'Progress changed on another device; sync again.', 'stale');
  const cur = await c.db.prepare('SELECT updated_at FROM progress WHERE user_id = ?').bind(user.id).first();
  const current = cur ? cur.updated_at : 0;
  if (base !== null && base !== current) throw stale();
  // One statement, so a write from another device between the SELECT and here can't be lost:
  // the update only applies if the stored version is still the one we checked.
  const row = await c.db.prepare(
    `INSERT INTO progress (user_id, data, updated_at, size) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(user_id) DO UPDATE SET data = excluded.data,
       updated_at = MAX(excluded.updated_at, progress.updated_at + 1), size = excluded.size
       WHERE progress.updated_at = ?5
     RETURNING updated_at`,
  ).bind(user.id, blob, Math.max(Date.now(), current + 1), blob.length, current).first();
  if (!row) throw stale();
  return [200, { ok: true, updatedAt: row.updated_at, size: blob.length }];
}

async function rDeleteAccount(c) {
  const user = await c.currentUser();
  const data = await c.readJson();
  // Counted per login session: whoever holds a stolen one can't use up the owner's tries. A right guess ends the account.
  await c.rate('delete', user.token_hash, c.cfg.rateLogin);
  const pw = cut(pyStr(truthy(data.password) ? data.password : ''), MAX_PASSWORD);
  if (!(await verifyPassword(pw, user.password_hash))) throw new ApiError(403, 'Password is incorrect.', 'bad_credentials');
  // D1 enforces foreign keys, so the cascade would do this too. Spelled out to be safe.
  await c.db.batch([
    c.db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
    c.db.prepare('DELETE FROM progress WHERE user_id = ?').bind(user.id),
    // Their reports, plus logged-out ones carrying the same (already normalised) address.
    c.db.prepare('DELETE FROM reports WHERE user_id = ? OR (user_id IS NULL AND email = ?)').bind(user.id, user.email),
    c.db.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
  ]);
  return [200, { ok: true }];
}

async function rReport(c) {
  await c.rate('report', rateKey(c.clientIp()), c.cfg.rateReport);
  const data = await c.readJson();
  const reason = pyStr(truthy(data.reason) ? data.reason : '');
  if (!REPORT_REASONS.includes(reason)) throw new ApiError(400, 'Pick a reason.', 'bad_reason');
  const message = cut(pyStr(truthy(data.message) ? data.message : '').trim(), 4000);
  const email = pyStr(truthy(data.email) ? data.email : '').trim().toLowerCase();
  if (email && !EMAIL_RE.test(email)) {
    throw new ApiError(400, "That email address doesn't look right. Leave it blank if you prefer.", 'bad_email');
  }
  if (reason === 'other' && !message && !truthy(data.questionId)) throw new ApiError(400, 'Tell us what went wrong.', 'empty');
  const user = await c.currentUser(false);
  const clientId = text(data.clientId, 64);
  // user_id is read as the row is written: an account deleted a moment ago has no session left.
  const res = await c.db.prepare(
    `INSERT OR IGNORE INTO reports (client_id, created_at, question_id, skill, section, reason, message, email,
       user_id, app_version, user_agent) VALUES (?,?,?,?,?,?,?,?,(SELECT user_id FROM sessions WHERE token_hash = ?),?,?)`,
  ).bind(clientId, nowS(), text(data.questionId, 80), text(data.skill, 80), text(data.section, 20), reason, message,
    email || null, user ? user.token_hash : null, text(data.appVersion, 20), text(c.request.headers.get('User-Agent'), 300)).run();
  if (res.meta.changes === 0 && clientId) {
    const row = await c.db.prepare('SELECT id FROM reports WHERE client_id = ?').bind(clientId).first();
    return [200, { ok: true, id: row.id, duplicate: true }];
  }
  return [201, { ok: true, id: res.meta.last_row_id }];
}

async function rAdminReports(c) {
  const token = c.bearer();
  if (!c.cfg.adminToken) throw new ApiError(404, 'Admin API is off. Set ADMIN_TOKEN to enable it.');
  // Compare digests so neither the length nor the content leaks through timing.
  const ok = token && constantTimeEqual(await sha256hex(token), await sha256hex(c.cfg.adminToken));
  if (!ok) {
    await c.rate('admin', rateKey(c.clientIp()), [20, 300]);
    throw new ApiError(401, 'Bad admin token.');
  }
  const status = c.url.searchParams.get('status') || 'open';
  const limitRaw = (c.url.searchParams.get('limit') || '200').trim();
  const limit = /^[+-]?\d+$/.test(limitRaw) ? Math.max(1, Math.min(1000, parseInt(limitRaw, 10))) : 200;
  let q = 'SELECT r.*, u.email AS account_email FROM reports r LEFT JOIN users u ON u.id = r.user_id';
  const args = [];
  if (status !== 'all') {
    q += ' WHERE r.status = ?';
    args.push(status);
  }
  q += ' ORDER BY r.created_at DESC, r.id DESC LIMIT ?';
  args.push(limit);
  const { results } = await c.db.prepare(q).bind(...args).all();
  const reports = results.map((r) => ({
    id: r.id, createdAt: r.created_at * 1000, questionId: r.question_id, skill: r.skill, section: r.section,
    reason: r.reason, message: r.message, email: r.email || r.account_email, appVersion: r.app_version,
    userAgent: r.user_agent, status: r.status,
  }));
  return [200, { reports, count: reports.length }];
}

const ROUTES = {
  'GET /api/health': rHealth,
  'POST /api/signup': rSignup,
  'POST /api/login': rLogin,
  'POST /api/logout': rLogout,
  'POST /api/password/forgot': rForgot,
  'POST /api/password/reset': rReset,
  'GET /api/account': rAccount,
  'DELETE /api/account': rDeleteAccount,
  'GET /api/progress': rGetProgress,
  'PUT /api/progress': rPutProgress,
  'POST /api/report': rReport,
  'GET /api/admin/reports': rAdminReports,
};
const PATHS = new Set(Object.keys(ROUTES).map((k) => k.split(' ')[1]));

// ---------------------------------------------------------------- HTTP

function corsOrigin(request, cfg) {
  const origin = (request.headers.get('Origin') || '').replace(/\/+$/, '');
  if (origin && (cfg.allowedOrigins.has(origin) || cfg.allowedOrigins.has('*'))) return origin;
  return null;
}

function apiHeaders(request, cfg, url, extra = {}) {
  const h = new Headers({ ...SECURITY_HEADERS, 'Cache-Control': 'no-store', ...extra });
  if (url.protocol === 'https:') h.set('Strict-Transport-Security', 'max-age=31536000');
  const origin = corsOrigin(request, cfg);
  if (origin) {
    h.set('Access-Control-Allow-Origin', origin);
    h.set('Vary', 'Origin');
  }
  return h;
}

function json(request, cfg, url, status, obj, extra) {
  const headers = apiHeaders(request, cfg, url, { 'Content-Type': 'application/json; charset=utf-8', ...extra });
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(obj), { status, headers });
}

async function handleApi(request, env, exec, url) {
  const cfg = loadConfig(env);
  if (request.method === 'OPTIONS') {
    const extra = corsOrigin(request, cfg) ? {
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '600',
    } : {};
    return new Response(null, { status: 204, headers: apiHeaders(request, cfg, url, extra) });
  }
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  const path = url.pathname.replace(/\/+$/, '');
  try {
    const route = ROUTES[`${method} ${path}`];
    if (!route) {
      if (PATHS.has(path)) throw new ApiError(405, 'Method not allowed.', 'method_not_allowed');
      throw new ApiError(404, 'No such endpoint.');
    }
    if (!env.DB) throw new Error('D1 binding "DB" is missing (see wrangler.toml).');
    const [status, obj] = await route(new Ctx(request, env, exec, cfg, url));
    return json(request, cfg, url, status, obj);
  } catch (e) {
    if (e instanceof ApiError) return json(request, cfg, url, e.status, { error: e.message, code: e.code }, e.headers);
    console.error(`API error on ${request.method} ${path}:`, e && e.stack ? e.stack : e);
    return json(request, cfg, url, 500, { error: 'Server error.', code: 'server_error' });
  }
}

/** The Worker's fetch handler (src/index.js exports it). */
export async function handleFetch(request, env, exec) {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/')) return handleApi(request, env, exec, url);
  // Only reached for paths with no matching static file (or when [assets] is off).
  if (env.ASSETS) return env.ASSETS.fetch(request);
  return new Response('Not found', { status: 404, headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' } });
}
