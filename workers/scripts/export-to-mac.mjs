#!/usr/bin/env node
// The reverse of import-from-mac.mjs: dumps D1 into the `daybreak-export` v1 JSON that
// `server/app.py import` reads.
//
//   cd workers && node scripts/export-to-mac.mjs --remote daybreak-export.json
//
// Then import it on the Mac: see "Switching between the Mac and Workers" in workers/README.md.
//
// Sessions aren't exported (students log in once more after a move), same as app.py.
import { writeFileSync } from 'node:fs';
import { d1, positional, target } from './wrangler-d1.mjs';

const argv = process.argv.slice(2);
const [outFile] = positional(argv);
if (!outFile) {
  console.error('usage: node scripts/export-to-mac.mjs (--remote | --local [--persist-to dir]) [--db daybreak] <out.json>');
  process.exit(2);
}
const { db, where } = target(argv);
const json = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };

const users = d1(db, where, 'SELECT id, email, password_hash, created_at, last_login_at, entitlements FROM users ORDER BY id')
  .map((u) => ({ ...u, entitlements: json(u.entitlements, {}) }));
const progress = d1(db, where, 'SELECT user_id, data, updated_at FROM progress ORDER BY user_id')
  .map((p) => ({ user_id: p.user_id, data: json(p.data, {}), updated_at: p.updated_at }));
const reports = d1(db, where, 'SELECT id, client_id, created_at, question_id, skill, section, reason, message, email, ' +
  'user_id, app_version, user_agent, status FROM reports ORDER BY id');

const dump = { format: 'daybreak-export', version: 1, exported_at: Date.now(), users, progress, reports };
writeFileSync(outFile, JSON.stringify(dump, null, 1), { mode: 0o600 }); // contains password hashes
console.error(`Exported ${users.length} users, ${progress.length} progress blobs, ${reports.length} reports -> ${outFile}`);
