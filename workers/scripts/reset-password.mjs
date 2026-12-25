#!/usr/bin/env node
// D1 version of `server/app.py reset-password`: sets a new password and logs the account
// out everywhere. The new password is read from stdin (one line).
//
//   cd workers && node scripts/reset-password.mjs --remote kid@example.com
import { createInterface } from 'node:readline';
import { hashPassword, WEBCRYPTO_MAX_ITERATIONS } from '../src/crypto.js';
import { sqlString } from './import-from-mac.mjs';
import { d1, positional, target } from './wrangler-d1.mjs';

const argv = process.argv.slice(2);
const [emailArg] = positional(argv);
if (!emailArg) {
  console.error('usage: node scripts/reset-password.mjs (--remote | --local [--persist-to dir]) <email>   (password on stdin)');
  process.exit(2);
}
const { db, where } = target(argv);
const email = emailArg.trim().toLowerCase();
if (process.stdin.isTTY) process.stderr.write(`New password for ${email} (shown as you type): `);
const pw = await new Promise((res) => createInterface({ input: process.stdin }).once('line', res));
if (!pw || pw.length < 8) { console.error('Use at least 8 characters.'); process.exit(1); }
const iterations = Number(process.env.PBKDF2_ITERATIONS || WEBCRYPTO_MAX_ITERATIONS);
const hash = await hashPassword(pw, iterations);
const found = d1(db, where, `SELECT id FROM users WHERE email = ${sqlString(email)}`);
if (!found.length) { console.error(`No account for ${email}.`); process.exit(1); }
d1(db, where, `UPDATE users SET password_hash = ${sqlString(hash)} WHERE id = ${found[0].id}; ` +
  `DELETE FROM sessions WHERE user_id = ${found[0].id}; DELETE FROM password_resets WHERE user_id = ${found[0].id}`);
console.error(`Password for ${email} changed; all their devices are logged out.`);
