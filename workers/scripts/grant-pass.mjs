#!/usr/bin/env node
// D1 version of `server/app.py grant-pass | revoke-pass | early-access`: edits an account's
// entitlements (the same shape as server/app.py; see server/API.md, "Entitlements").
//
//   cd workers && node scripts/grant-pass.mjs --remote kid@example.com 2027-03-06 [--order ord_123]
//   cd workers && node scripts/grant-pass.mjs --remote --revoke kid@example.com
//   cd workers && node scripts/grant-pass.mjs --remote --early-access off kid@example.com
import { entitlementsOf, withPass, withoutPass } from '../src/api.js';
import { sqlString } from './import-from-mac.mjs';
import { d1, positional, target } from './wrangler-d1.mjs';

const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
const order = flag('--order');
const early = flag('--early-access');
const rest = positional(argv).filter((a) => a !== order && a !== early);
const [emailArg, until] = rest;
const revoke = argv.includes('--revoke');
if (!emailArg || (!revoke && !early && !until) || (early && !['on', 'off'].includes(early))) {
  console.error('usage: node scripts/grant-pass.mjs (--remote | --local [--persist-to dir]) <email> <YYYY-MM-DD> [--order id]\n' +
    '       ... --revoke <email>\n       ... --early-access on|off <email>');
  process.exit(2);
}
const { db, where } = target(argv);
const email = emailArg.trim().toLowerCase();
const found = d1(db, where, `SELECT id, entitlements FROM users WHERE email = ${sqlString(email)}`);
if (!found.length) { console.error(`No account for ${email}.`); process.exit(1); }
let ent = entitlementsOf(found[0].entitlements);
try {
  if (revoke) ent = withoutPass(ent);
  else if (early) ent = { ...ent, earlyAccess: early === 'on' };
  else ent = withPass(ent, until, order);
} catch (e) {
  console.error(`Bad date ${JSON.stringify(until)}: ${e.message}.`);
  process.exit(1);
}
d1(db, where, `UPDATE users SET entitlements = ${sqlString(JSON.stringify(ent))} WHERE id = ${found[0].id}`);
console.error(`${email}: ${JSON.stringify(ent)}`);
