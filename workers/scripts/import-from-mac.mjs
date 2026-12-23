#!/usr/bin/env node
// Turns the Mac server's export into SQL for D1.
//
//   (first export on the Mac: see "Switching between the Mac and Workers" in workers/README.md)
//   node workers/scripts/import-from-mac.mjs daybreak-export.json > import.sql
//   cd workers && npx wrangler d1 execute daybreak -c wrangler.api.toml --remote --file ../import.sql
//
// Input: the `daybreak-export` version 1 JSON that `server/app.py export` writes
// ({format, version, users[], progress[], reports[]}; login sessions are not exported,
// so everyone logs in once on the new backend).
//
// Same rules as `server/app.py import`: users are matched by email, and an email that
// already exists in D1 is left untouched along with its progress. The output is safe to
// run twice. --replace starts by deleting everything in D1 instead.
//
// D1 rejects any SQL statement over 100 KB, so big progress blobs are written in pieces.
// Hashes over 100,000 PBKDF2 iterations can't be checked on Workers: the script warns
// and those people need a password reset (see README).

import { readFileSync, writeFileSync } from 'node:fs';
import { pyDumps } from '../src/api.js';
import { parseHash, WEBCRYPTO_MAX_ITERATIONS } from '../src/crypto.js';

const CHUNK = 40_000; // chars per piece; quoting can at most double it, staying under 100 KB
const D1_MAX_VALUE = 2_000_000;

export function sqlString(v) {
  if (v === null || v === undefined) return 'NULL';
  return `'${String(v).replace(/\u0000/g, '').replace(/'/g, "''")}'`;
}

function sqlInt(v, fallback = 'NULL') {
  const n = Number(v);
  return Number.isFinite(n) ? String(Math.trunc(n)) : fallback;
}

/** Returns { sql, warnings, counts }. */
export function exportToSql(dump, { replace = false } = {}) {
  if (!dump || dump.format !== 'daybreak-export' || dump.version !== 1) {
    throw new Error('Not a daybreak-export version 1 file (make one with: python3 server/app.py export <file.json>).');
  }
  const out = [
    `-- Daybreak import generated ${new Date().toISOString()} from an export made at ${new Date(dump.exported_at || 0).toISOString()}`,
    '-- Apply with: npx wrangler d1 execute daybreak -c wrangler.api.toml --remote --file <this file>',
    'PRAGMA defer_foreign_keys = true;',
  ];
  const warnings = [];
  const counts = { users: 0, progress: 0, reports: 0, skippedProgress: 0 };
  if (replace) {
    out.push('DELETE FROM sessions;', 'DELETE FROM progress;', 'DELETE FROM reports;', 'DELETE FROM users;', 'DELETE FROM rate_limits;');
  }

  const users = new Map(); // export id -> { email, hash }
  for (const u of dump.users || []) {
    const email = String(u.email || '').trim().toLowerCase();
    const hash = String(u.password_hash || '');
    const parsed = parseHash(hash);
    if (!email || !parsed) throw new Error(`User ${email || u.id} has an unsupported password hash.`);
    if (parsed.iterations > WEBCRYPTO_MAX_ITERATIONS) {
      warnings.push(`${email}: hash uses ${parsed.iterations} iterations; Workers can only check up to ${WEBCRYPTO_MAX_ITERATIONS}. ` +
        'Reset this password (server/app.py reset-password before exporting, or scripts/reset-password.mjs after).');
    }
    users.set(u.id, { email, hash });
    const ent = u.entitlements && typeof u.entitlements === 'object' ? u.entitlements : {};
    out.push(
      'INSERT INTO users (email, password_hash, created_at, last_login_at, entitlements) ' +
      `SELECT ${sqlString(email)}, ${sqlString(hash)}, ${sqlInt(u.created_at, String(Math.floor(Date.now() / 1000)))}, ` +
      `${sqlInt(u.last_login_at)}, ${sqlString(JSON.stringify(ent))} ` +
      `WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = ${sqlString(email)});`,
    );
    counts.users++;
  }

  // "The user we just imported": same email AND same hash, so an account that already
  // existed in D1 under that email (different salt, so different hash) is never touched.
  const owner = (u) => `(SELECT id FROM users WHERE email = ${sqlString(u.email)} AND password_hash = ${sqlString(u.hash)})`;

  for (const p of dump.progress || []) {
    const u = users.get(p.user_id);
    if (!u) continue;
    const blob = pyDumps(p.data);
    if (blob.length > D1_MAX_VALUE - 1024) {
      warnings.push(`${u.email}: progress is ${blob.length} bytes, over D1's 2 MB value limit. Skipped; it stays on the Mac.`);
      counts.skippedProgress++;
      continue;
    }
    const pieces = [];
    for (let i = 0; i < blob.length; i += CHUNK) pieces.push(blob.slice(i, i + CHUNK));
    if (!pieces.length) pieces.push('');
    // Written with updated_at = -1 as an "import in progress" marker, then finished.
    out.push(`INSERT OR IGNORE INTO progress (user_id, data, updated_at, size) SELECT id, ${sqlString(pieces[0])}, -1, 0 ` +
      `FROM users WHERE email = ${sqlString(u.email)} AND password_hash = ${sqlString(u.hash)};`);
    for (const piece of pieces.slice(1)) {
      out.push(`UPDATE progress SET data = data || ${sqlString(piece)} WHERE updated_at = -1 AND user_id = ${owner(u)};`);
    }
    out.push(`UPDATE progress SET updated_at = ${sqlInt(p.updated_at, '1')}, size = length(data) WHERE updated_at = -1 AND user_id = ${owner(u)};`);
    counts.progress++;
  }

  for (const r of dump.reports || []) {
    const u = users.get(r.user_id);
    const values = [
      sqlString(r.client_id ?? null), sqlInt(r.created_at, '0'), sqlString(r.question_id ?? null), sqlString(r.skill ?? null),
      sqlString(r.section ?? null), sqlString(r.reason || 'other'), sqlString(r.message || ''), sqlString(r.email ?? null),
      u ? owner(u) : 'NULL', sqlString(r.app_version ?? null), sqlString(r.user_agent ?? null), sqlString(r.status || 'open'),
    ].join(', ');
    // client_id is UNIQUE, so OR IGNORE dedupes those; reports without one are matched on content.
    const dedupe = r.client_id ? '' : ` WHERE NOT EXISTS (SELECT 1 FROM reports WHERE client_id IS NULL AND created_at = ${sqlInt(r.created_at, '0')} ` +
      `AND reason = ${sqlString(r.reason || 'other')} AND message = ${sqlString(r.message || '')} AND question_id IS ${sqlString(r.question_id ?? null)})`;
    out.push('INSERT OR IGNORE INTO reports (client_id, created_at, question_id, skill, section, reason, message, email, user_id, ' +
      `app_version, user_agent, status) SELECT ${values}${dedupe};`);
    counts.reports++;
  }
  return { sql: out.join('\n') + '\n', warnings, counts };
}

function main(argv) {
  const args = argv.filter((a) => !a.startsWith('--'));
  const replace = argv.includes('--replace');
  const outIdx = argv.indexOf('--out');
  const outFile = outIdx >= 0 ? argv[outIdx + 1] : null;
  const input = args.filter((a) => a !== outFile)[0];
  if (!input || argv.includes('--help')) {
    console.error('usage: node scripts/import-from-mac.mjs <daybreak-export.json> [--replace] [--out import.sql]');
    process.exit(2);
  }
  const { sql, warnings, counts } = exportToSql(JSON.parse(readFileSync(input, 'utf8')), { replace });
  if (outFile) writeFileSync(outFile, sql, { mode: 0o600 }); // contains password hashes
  else process.stdout.write(sql);
  for (const w of warnings) console.error(`warning: ${w}`);
  console.error(`import SQL: ${counts.users} users, ${counts.progress} progress blobs, ${counts.reports} reports` +
    (counts.skippedProgress ? `, ${counts.skippedProgress} progress blobs skipped` : '') + (replace ? ' (replaces everything in D1)' : ''));
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
