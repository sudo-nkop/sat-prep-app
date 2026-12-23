#!/usr/bin/env node
// Copies ../www into ./public (skipping dotfiles) and writes public/_headers so static
// files get the same security headers server/app.py sends. Run by wrangler's [build] step.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CSP, SECURITY_HEADERS } from '../src/api.js';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', '..', 'www');
const out = join(here, '..', 'public');

if (!existsSync(join(src, 'index.html'))) {
  console.error(`prepare-assets: no index.html in ${src}`);
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(src, out, { recursive: true, filter: (p) => !basename(p).startsWith('.') || p === src });

const headers = Object.entries({ ...SECURITY_HEADERS, 'Content-Security-Policy': CSP, 'Strict-Transport-Security': 'max-age=31536000' })
  .map(([k, v]) => `  ${k}: ${v}`).join('\n');
writeFileSync(join(out, '_headers'), `/*
${headers}

/vendor/*
  ! Cache-Control
  Cache-Control: public, max-age=604800

/icons/*
  ! Cache-Control
  Cache-Control: public, max-age=604800
`);
// wrangler.toml sets html_handling = "none" (no redirects away from *.html), so "/" needs a rewrite.
writeFileSync(join(out, '_redirects'), '/ /index.html 200\n');
// Optional: DAYBREAK_API_BASE='' (or a URL) rewrites apiBase in the copied config.js, e.g.
// to make a Worker-hosted copy of the app use its own /api while www/config.js points at the Mac.
if (process.env.DAYBREAK_API_BASE !== undefined) {
  const cfgPath = join(out, 'config.js');
  const cfg = readFileSync(cfgPath, 'utf8');
  writeFileSync(cfgPath, cfg.replace(/apiBase:\s*(['"]).*?\1/, `apiBase: ${JSON.stringify(process.env.DAYBREAK_API_BASE)}`));
}
console.log(`prepare-assets: copied ${src} -> ${out}`);
