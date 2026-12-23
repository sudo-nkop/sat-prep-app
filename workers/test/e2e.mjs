#!/usr/bin/env node
// End-to-end interchangeability check, all local (no Cloudflare account):
//
//  1. Runs the same scripted conversation against server/app.py and against this Worker
//     under `wrangler dev --local`, and fails if any status code, error code, JSON key set
//     or CORS header differs.
//  2. Moves data Mac -> Workers: `app.py export` -> import-from-mac.mjs -> `wrangler d1
//     execute --local`, then logs in on the Worker with the Mac password and compares progress.
//  3. Moves data Workers -> Mac: export-to-mac.mjs -> `app.py import`, then checks a password
//     set on the Worker verifies in Python.
//
//   npm run test:e2e                       # expects ../server/app.py
//   PY_SERVER=/path/to/server/app.py npm run test:e2e
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PY = resolve(process.env.PY_SERVER || join(root, '..', 'server', 'app.py'));
if (!existsSync(PY)) {
  console.error(`e2e: no Python server at ${PY}; set PY_SERVER=/path/to/server/app.py`);
  process.exit(1);
}
const tmp = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'daybreak-e2e-'));
const ORIGIN = 'https://example.github.io';
const ADMIN = 'e2e-admin-token';
const LIMITS = { RATE_LIMIT_SIGNUP: '50/60', RATE_LIMIT_LOGIN: '50/60', RATE_LIMIT_REPORT: '4/60' };
const procs = [];
let failures = 0;
const fail = (msg) => { failures++; console.log(`FAIL ${msg}`); };
const ok = (msg) => console.log(`ok   ${msg}`);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], ...opts });
const wranglerEnv = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' };

function start(name, cmd, args, env, port) {
  const p = spawn(cmd, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = '';
  p.stdout.on('data', (d) => { log += d; });
  p.stderr.on('data', (d) => { log += d; });
  procs.push(p);
  return (async () => {
    for (let i = 0; i < 240; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (r.ok) return;
      } catch { /* not up yet */ }
      if (p.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`${name} didn't start:\n${log}`);
  })();
}

function cleanup() {
  for (const p of procs) { try { process.kill(-p.pid, 'SIGTERM'); } catch { /* gone */ } }
  rmSync(tmp, { recursive: true, force: true });
}
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));

async function call(base, method, path, { body, token, headers = {}, raw } = {}) {
  const h = { ...headers };
  let data = raw;
  if (body !== undefined) { data = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method, headers: h, body: data });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = `<non-JSON: ${text.slice(0, 40)}>`; }
  return { status: res.status, body: json, headers: res.headers };
}

/** What has to match between backends: status, error code, key set, selected headers. */
function shape(r) {
  const h = (k) => r.headers.get(k);
  return {
    status: r.status,
    code: r.body && typeof r.body === 'object' ? r.body.code ?? null : null,
    keys: r.body && typeof r.body === 'object' && !Array.isArray(r.body) ? Object.keys(r.body).filter((k) => k !== 'backend').sort() : typeof r.body,
    contentType: h('Content-Type'),
    cache: h('Cache-Control'),
    acao: h('Access-Control-Allow-Origin'),
    acam: h('Access-Control-Allow-Methods'),
    acah: h('Access-Control-Allow-Headers'),
    retryAfter: h('Retry-After') ? 'set' : null,
    nosniff: h('X-Content-Type-Options'),
    frame: h('X-Frame-Options'),
  };
}

async function conversation(base, tag) {
  const steps = [];
  const step = async (name, method, path, opts) => {
    const r = await call(base, method, path, opts);
    steps.push([name, shape(r)]);
    return r;
  };
  const email = `kid-${tag}@example.com`;
  const o = { Origin: ORIGIN };
  await step('health', 'GET', '/api/health', { headers: o });
  await step('health trailing slash', 'GET', '/api/health/');
  const s = await step('signup', 'POST', '/api/signup', { body: { birth: '2008-05', email, password: 'correct horse' }, headers: o });
  const token = s.body.token;
  await step('signup duplicate', 'POST', '/api/signup', { body: { birth: '2008-05', email: email.toUpperCase(), password: 'another one' } });
  await step('signup bad email', 'POST', '/api/signup', { body: { birth: '2008-05', email: 'nope', password: 'long enough' } });
  await step('signup weak', 'POST', '/api/signup', { body: { birth: '2008-05', email: 'x@y.co', password: 'short' } });
  await step('signup long', 'POST', '/api/signup', { body: { birth: '2008-05', email: 'x@y.co', password: 'p'.repeat(257) } });
  await step('signup no birth date', 'POST', '/api/signup', { body: { email: 'x@y.co', password: 'long enough' } });
  await step('signup too young', 'POST', '/api/signup', { body: { birth: `${new Date().getUTCFullYear() - 5}-01`, email: 'x@y.co', password: 'long enough' } });
  await step('forgot password, email off', 'POST', '/api/password/forgot', { body: { email } });
  await step('reset with a bad link', 'POST', '/api/password/reset', { body: { token: 'nope', password: 'long enough' } });
  await step('signup not json', 'POST', '/api/signup', { raw: 'nope', headers: { 'Content-Type': 'application/json' } });
  await step('signup array', 'POST', '/api/signup', { raw: '[]', headers: { 'Content-Type': 'application/json' } });
  const l = await step('login', 'POST', '/api/login', { body: { email: ` ${email.toUpperCase()} `, password: 'correct horse' } });
  await step('login wrong', 'POST', '/api/login', { body: { email, password: 'wrong pass' } });
  await step('login ghost', 'POST', '/api/login', { body: { email: 'ghost@example.com', password: 'wrong pass' } });
  await step('account', 'GET', '/api/account', { token });
  await step('account no token', 'GET', '/api/account');
  await step('account bad token', 'GET', '/api/account', { token: 'nope' });
  await step('progress empty', 'GET', '/api/progress', { token });
  const blob = { v: 1, keys: { 'sat-app:history': '[{"when":"x"}]', 'sat-app:notes': 'café ✓ 😀' }, stamps: { 'sat-app:history': 5 } };
  const p1 = await step('progress put', 'PUT', '/api/progress', { body: { data: blob, baseUpdatedAt: 0 }, token, headers: o });
  await step('progress stale', 'PUT', '/api/progress', { body: { data: blob, baseUpdatedAt: 0 }, token });
  await step('progress put next', 'PUT', '/api/progress', { body: { data: blob, baseUpdatedAt: p1.body.updatedAt }, token });
  await step('progress foreign key', 'PUT', '/api/progress', { body: { data: { keys: { 'other:x': '1' } } }, token });
  await step('progress excluded key', 'PUT', '/api/progress', { body: { data: { keys: { 'sat-app:auth': '1' } } }, token });
  await step('progress non-string', 'PUT', '/api/progress', { body: { data: { keys: { 'sat-app:x': 1 } } }, token });
  await step('progress data array', 'PUT', '/api/progress', { body: { data: [] }, token });
  await step('progress too big', 'PUT', '/api/progress', { body: { data: { keys: { 'sat-app:x': 'x'.repeat(5000) } } }, token });
  const g = await step('progress get', 'GET', '/api/progress', { token });
  if (!isDeepStrictEqual(g.body.data, blob)) fail(`${tag}: progress round-trip changed the data`);
  await step('preflight allowed', 'OPTIONS', '/api/progress', { headers: { ...o, 'Access-Control-Request-Method': 'PUT' } });
  await step('preflight other origin', 'OPTIONS', '/api/progress', { headers: { Origin: 'https://evil.example' } });
  await step('preflight unknown path', 'OPTIONS', '/api/whatever', { headers: o });
  const rep = { reason: 'wrong-answer', questionId: 'm-alge-001', clientId: `c-${tag}`, message: 'B not C', email: 'Kid@Example.com' };
  await step('report', 'POST', '/api/report', { body: rep, token: 'invalid-is-ignored' });
  await step('report duplicate', 'POST', '/api/report', { body: rep });
  await step('report bad reason', 'POST', '/api/report', { body: { reason: 'spam' } });
  await step('report linked', 'POST', '/api/report', { body: { reason: 'typo', questionId: 'q2' }, token });
  await step('report rate limited', 'POST', '/api/report', { body: { reason: 'typo', questionId: 'q3' } });
  await step('report too big', 'POST', '/api/report', { body: { reason: 'typo', message: 'x'.repeat(20000) } });
  await step('admin no token', 'GET', '/api/admin/reports');
  await step('admin wrong token', 'GET', '/api/admin/reports', { token: 'wrong' });
  const a = await step('admin list', 'GET', '/api/admin/reports?status=all&limit=x', { token: ADMIN });
  steps.push(['admin rows', a.body.reports.map((r) => [r.questionId, r.reason, r.email && r.email.replace(`-${tag}@`, '-TAG@'), Object.keys(r).sort().join()])]);
  await step('unknown endpoint', 'GET', '/api/nope');
  await step('wrong method', 'GET', '/api/login');
  await step('logout', 'POST', '/api/logout', { token: l.body.token });
  await step('after logout', 'GET', '/api/account', { token: l.body.token });
  await step('logout no token', 'POST', '/api/logout');
  await step('delete wrong password', 'DELETE', '/api/account', { body: { password: 'nope nope' }, token });
  await step('delete', 'DELETE', '/api/account', { body: { password: 'correct horse' }, token });
  await step('after delete', 'GET', '/api/account', { token });
  return steps;
}

try {
  const pyPort = 18000 + Math.floor(Math.random() * 1000);
  const wkPort = pyPort + 1000;
  const macDb = join(tmp, 'mac.sqlite3');
  const persist = join(tmp, 'd1');

  console.log(`e2e: Python ${PY} on :${pyPort}, Worker on :${wkPort}, scratch ${tmp}`);
  const pyEnv = { ...process.env, ...LIMITS, ADMIN_TOKEN: ADMIN, ALLOWED_ORIGINS: ORIGIN, DB_PATH: macDb, MAX_PROGRESS_BYTES: '4096', TRUST_PROXY: '1' };
  const pyUp = start('python', 'python3', [PY, '--port', String(pyPort), '--static', join(root, '..', 'www')], pyEnv, pyPort);

  run('npx', ['wrangler', 'd1', 'execute', 'daybreak', '-c', 'wrangler.api.toml', '--local', '--persist-to', persist, '--file', 'schema.sql'], { env: wranglerEnv });
  const vars = { ...LIMITS, ADMIN_TOKEN: ADMIN, ALLOWED_ORIGINS: ORIGIN, MAX_PROGRESS_BYTES: '4096' };
  const wkUp = start('wrangler', 'npx', ['wrangler', 'dev', '-c', 'wrangler.api.toml', '--local', '--persist-to', persist, '--port', String(wkPort), '--ip', '127.0.0.1',
    ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])], wranglerEnv, wkPort);
  await Promise.all([pyUp, wkUp]);
  const PYB = `http://127.0.0.1:${pyPort}`;
  const WKB = `http://127.0.0.1:${wkPort}`;

  // 1. Same conversation, same answers.
  const [pySteps, wkSteps] = [await conversation(PYB, 'py'), await conversation(WKB, 'wk')];
  for (let i = 0; i < Math.max(pySteps.length, wkSteps.length); i++) {
    const [name, a] = pySteps[i] || ['?'];
    const b = (wkSteps[i] || [])[1];
    if (isDeepStrictEqual(a, b)) ok(`same answer: ${name}`);
    else fail(`differs: ${name}\n  python: ${JSON.stringify(a)}\n  worker: ${JSON.stringify(b)}`);
  }

  // Static files from [assets] get the security headers from public/_headers.
  const page = await fetch(`${WKB}/`);
  const html = await page.text();
  if (page.status === 200 && html.includes('<html') && (page.headers.get('Content-Security-Policy') || '').includes("frame-ancestors 'none'")
    && page.headers.get('X-Content-Type-Options') === 'nosniff') ok('Worker serves www/ with the security headers');
  else fail(`static: ${page.status} ${JSON.stringify([...page.headers])}`);

  // 2. Mac -> Workers.
  const mover = { birth: '2008-05', email: 'mover@example.com', password: 'mac password ✓' };
  const ms = await call(PYB, 'POST', '/api/signup', { body: mover });
  const moverBlob = { v: 1, keys: { 'sat-app:question-log': JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ id: `q${i}`, note: "it's ünïcode" }))) }, stamps: {} };
  await call(PYB, 'PUT', '/api/progress', { body: { data: moverBlob }, token: ms.body.token });
  await call(PYB, 'POST', '/api/report', {
    body: { reason: 'typo', questionId: 'moved-q', clientId: 'moved-1' }, token: ms.body.token,
    headers: { 'CF-Connecting-IP': '198.51.100.7' }, // the conversation used up the report limit for 127.0.0.1
  });
  const macProgress = (await call(PYB, 'GET', '/api/progress', { token: ms.body.token })).body;
  const dumpFile = join(tmp, 'dump.json');
  run('python3', [PY, '--db', macDb, 'export', dumpFile]);
  const sqlFile = join(tmp, 'import.sql');
  run('node', ['scripts/import-from-mac.mjs', dumpFile, '--out', sqlFile]);
  for (let i = 0; i < 2; i++) { // twice: the import must be idempotent
    run('npx', ['wrangler', 'd1', 'execute', 'daybreak', '-c', 'wrangler.api.toml', '--local', '--persist-to', persist, '--file', sqlFile], { env: wranglerEnv });
  }
  const wl = await call(WKB, 'POST', '/api/login', { body: mover });
  if (wl.status === 200) ok('Mac account logs in on the Worker with its Mac password'); else fail(`moved login: ${wl.status} ${JSON.stringify(wl.body)}`);
  const wkProgress = (await call(WKB, 'GET', '/api/progress', { token: wl.body.token })).body;
  if (isDeepStrictEqual(wkProgress, macProgress)) ok('progress (data and updatedAt) identical after the move'); else fail('moved progress differs');
  const wa = await call(WKB, 'GET', '/api/admin/reports?status=all', { token: ADMIN });
  const moved = wa.body.reports.filter((r) => r.questionId === 'moved-q');
  if (moved.length === 1 && moved[0].email === mover.email) ok('report moved once, still linked to the account'); else fail(`moved reports: ${JSON.stringify(moved)}`);

  // A blob far over D1's 100 KB statement limit, full of quotes, arrives intact.
  const { hashPassword } = await import('../src/crypto.js');
  const bigData = { v: 1, keys: { 'sat-app:question-log': JSON.stringify(Array.from({ length: 4000 }, (_, i) => ({ id: `q${i}`, t: "it's", u: 'ü' }))) }, stamps: { 'sat-app:question-log': 1 } };
  const bigDump = { format: 'daybreak-export', version: 1, exported_at: Date.now(), reports: [],
    users: [{ id: 7, email: 'big@example.com', password_hash: await hashPassword('big blob pw', 100000), created_at: 1700000000, last_login_at: null, entitlements: {} }],
    progress: [{ user_id: 7, data: bigData, updated_at: 1700000000123 }] };
  writeFileSync(join(tmp, 'big.json'), JSON.stringify(bigDump));
  run('node', ['scripts/import-from-mac.mjs', join(tmp, 'big.json'), '--out', join(tmp, 'big.sql')]);
  run('npx', ['wrangler', 'd1', 'execute', 'daybreak', '-c', 'wrangler.api.toml', '--local', '--persist-to', persist, '--file', join(tmp, 'big.sql')], { env: wranglerEnv });
  const bl = await call(WKB, 'POST', '/api/login', { body: { email: 'big@example.com', password: 'big blob pw' } });
  const bp = (await call(WKB, 'GET', '/api/progress', { token: bl.body.token })).body;
  if (isDeepStrictEqual(bp, { data: bigData, updatedAt: 1700000000123 })) ok(`${JSON.stringify(bigData).length}-byte progress imported in pieces, intact`);
  else fail('big progress import');

  // 3. Workers -> Mac.
  await call(WKB, 'POST', '/api/signup', { body: { birth: '2008-05', email: 'workeronly@example.com', password: 'made on workers' } });
  const backFile = join(tmp, 'back.json');
  run('node', ['scripts/export-to-mac.mjs', '--local', '--persist-to', persist, backFile], { env: wranglerEnv });
  const freshDb = join(tmp, 'fresh.sqlite3');
  run('python3', [PY, '--db', freshDb, 'import', backFile]);
  const check = run('python3', ['-c', `
import sys, sqlite3, json
sys.path.insert(0, ${JSON.stringify(dirname(PY))})
import app
db = sqlite3.connect(${JSON.stringify(freshDb)})
h = dict(db.execute('SELECT email, password_hash FROM users').fetchall())
p = db.execute("SELECT p.data, p.updated_at FROM progress p JOIN users u ON u.id = p.user_id WHERE u.email = 'mover@example.com'").fetchone()
print(json.dumps({'worker_pw': app.verify_password('made on workers', h['workeronly@example.com']),
                  'mover_pw': app.verify_password(${JSON.stringify(mover.password)}, h['mover@example.com']),
                  'data': json.loads(p[0]), 'updatedAt': p[1]}))`]);
  const back = JSON.parse(check);
  if (back.worker_pw && back.mover_pw) ok('Worker-made password verifies in app.py after export-to-mac + app.py import'); else fail(`passwords after move back: ${check}`);
  if (isDeepStrictEqual({ data: back.data, updatedAt: back.updatedAt }, macProgress)) ok('progress identical after the round trip back to the Mac');
  else fail('progress changed on the way back');
} catch (e) {
  fail(e.stack || String(e));
}
console.log(failures ? `\n${failures} failure(s)` : '\nWorker and server/app.py are interchangeable for every step checked.');
process.exit(failures ? 1 : 0);
