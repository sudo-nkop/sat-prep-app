#!/usr/bin/env node
// Checks password hashes travel both ways between this Worker and server/app.py:
// a hash made here verifies with Python's hashlib, and a fresh Python hash verifies here.
// Runs in Node, which has the same Web Crypto API as Workers. Needs python3.
import { execFileSync } from 'node:child_process';
import { hashPassword, verifyPassword } from '../src/crypto.js';

const py = (code, input) => execFileSync('python3', ['-c', code], { input, encoding: 'utf8' }).trim();
const PY_VERIFY = `
import sys, json, hashlib, hmac, base64
d = json.loads(sys.stdin.read())
algo, iters, salt, h = d['hash'].split('$')
dk = hashlib.pbkdf2_hmac('sha256', d['pw'].encode('utf-8'), base64.b64decode(salt), int(iters))
print('ok' if algo == 'pbkdf2_sha256' and hmac.compare_digest(dk, base64.b64decode(h)) else 'bad')`;
const PY_HASH = `
import sys, json, hashlib, base64, secrets
pw = json.loads(sys.stdin.read())
salt = secrets.token_bytes(16)
dk = hashlib.pbkdf2_hmac('sha256', pw.encode('utf-8'), salt, 100000)
print('pbkdf2_sha256$%d$%s$%s' % (100000, base64.b64encode(salt).decode(), base64.b64encode(dk).decode()))`;

let failed = 0;
const check = (name, cond) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond) failed++; };

for (const pw of ['correct horse', 'pässwörd ünïcode 😀', 'x'.repeat(256)]) {
  const workerHash = await hashPassword(pw, 100000);
  check(`Python verifies Worker hash (${pw.slice(0, 12)})`, py(PY_VERIFY, JSON.stringify({ pw, hash: workerHash })) === 'ok');
  check(`Python rejects wrong password`, py(PY_VERIFY, JSON.stringify({ pw: pw + '!', hash: workerHash })) === 'bad');
  const pyHash = py(PY_HASH, JSON.stringify(pw));
  check(`Worker verifies Python hash (${pw.slice(0, 12)})`, await verifyPassword(pw, pyHash));
  check(`Worker rejects wrong password`, !(await verifyPassword(pw + '!', pyHash)));
}
if (failed) { console.error(`${failed} cross-check(s) failed`); process.exit(1); }
console.log('password hashes are interchangeable with server/app.py');
