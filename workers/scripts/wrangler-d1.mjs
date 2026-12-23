// Runs `wrangler d1 execute` and returns the result rows. Shared by the export and
// reset-password scripts. `where` is ['--remote'] or ['--local', '--persist-to', dir].
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export function d1(db, where, sql) {
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', db, '-c', 'wrangler.api.toml', ...where, '--json', '--command', sql],
    { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });
  const parsed = JSON.parse(out.slice(out.indexOf('[')));
  return parsed.flatMap((r) => r.results || []);
}

/** Parses --remote | --local [--persist-to dir] | --db name from argv. */
export function target(argv) {
  const db = argv.includes('--db') ? argv[argv.indexOf('--db') + 1] : 'daybreak';
  if (argv.includes('--remote')) return { db, where: ['--remote'] };
  if (argv.includes('--local')) {
    const p = argv.indexOf('--persist-to');
    return { db, where: ['--local', ...(p >= 0 ? ['--persist-to', argv[p + 1]] : [])] };
  }
  console.error('Say --remote (the deployed D1) or --local [--persist-to dir] (wrangler dev data).');
  process.exit(2);
}

/** argv minus the flags target() understands. */
export function positional(argv) {
  const skip = new Set();
  for (const f of ['--db', '--persist-to']) if (argv.includes(f)) skip.add(argv.indexOf(f) + 1);
  return argv.filter((a, i) => !a.startsWith('--') && !skip.has(i));
}
