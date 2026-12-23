# Daybreak on Cloudflare Workers

Two configs:

* `wrangler.toml`: **production**. The `daybreak` Worker serves the static app on
  sat.constantinodev.com and nothing else: no API code, no D1. `/api/*` is a 404. Accounts, sync and
  reports go to `server/app.py` on the Mac at sat-api.constantinodev.com (`deploy/README.md`).
* `wrangler.api.toml`: **fallback, not deployed**. The same `/api/*` as `server/app.py`, on Workers + D1,
  with the same bodies, status codes, tokens, password hashes, CORS and security headers
  (`server/API.md`). Its tests still run.

The rest of this file is about the fallback, except the next section.

## Production deploys (sat.constantinodev.com)

Cloudflare Workers Builds deploys the `daybreak` Worker on every push to `main`. Its settings are in
the dashboard (Workers & Pages → daybreak → Settings → Builds): root directory `workers`, build
command empty, deploy command `npx wrangler deploy`, production branch `main`. The custom domain is
under Domains & Routes. Don't add a D1 binding to this Worker.

```
workers/
  wrangler.toml       production: static app only
  wrangler.api.toml   fallback API: D1 binding and settings
  src/index.js        Worker entry point (only the default export: workerd requires that)
  src/api.js          all the API logic, a port of server/app.py
  src/crypto.js       PBKDF2 hashes in app.py's format, tokens
  schema.sql          D1 tables: the same four as app.py, plus rate_limits
  scripts/            prepare-assets, import-from-mac, export-to-mac, reset-password
  test/               vitest suite (runs in workerd) and e2e.mjs (Worker vs app.py)
```

## What it costs

Stay on the **Workers Free plan: $0**. Its limits, for a study app with a handful of students:

| | Free plan | What Daybreak uses |
|---|---|---|
| Worker requests | 100,000 / day | only `/api/*` calls; a study session makes a few syncs |
| Static files (`www/`) | unlimited, free | served without running the Worker |
| CPU per request | 10 ms | see the caveat below |
| D1 storage | 5 GB per account, 500 MB per database | about 2 MB per student at most |
| D1 rows written | 100,000 / day | ~5 per login, ~2 per sync |
| D1 rows read | 5 million / day | a few per request |
| D1 backups | Time Travel, 7 days | automatic |

The Workers Paid plan is **$5 per month**. With a $15 total budget that's three months, so it isn't
the plan here. If you go over a free daily limit, requests fail until 00:00 UTC; nothing is charged.
The only cost is the domain you're buying anyway. The DNS has to be on Cloudflare (free) for a custom
domain like `api.example.com`.

## The caveat: CPU time on login and signup (test this first)

Free Workers get **10 ms of CPU per request**. Signup and login run PBKDF2-SHA256 with **100,000
iterations** (the most Web Crypto on Workers allows, and what `server/app.py` uses so hashes move
freely between the two). That is the heaviest thing this Worker does, and it may or may not fit in
10 ms. Cloudflare allows an occasional overrun but stops a Worker that keeps going over.

**This has not been tested on Cloudflare.** The local test runtime (workerd under `wrangler dev`
and vitest) does not enforce the CPU limit. So, right after the first deploy:

1. Sign up a test account and log in 5–10 times (in the app, or with the `curl` below).
2. If you ever get **error 1102 "Worker exceeded CPU time limit"** or a 503, or the dashboard
   (Workers & Pages → daybreak-api → Metrics → CPU time) shows signup/login near 10 ms, use a fallback:

   * **Fewer iterations (free).** Set `PBKDF2_ITERATIONS = "50000"` in `wrangler.api.toml` (or lower;
     the floor is 10,000) and deploy again. New hashes use the new count, and every existing hash is
     re-hashed to it the next time that person logs in. Hashes keep their count inside them
     (`pbkdf2_sha256$50000$…`), and `server/app.py` reads the count from the string, so they still
     work on the Mac. This is weaker against someone who steals the database, and only that case.
   * **Workers Paid ($5/month).** Up to 30 s CPU per request; keep 100,000.
   * **Keep accounts on the Mac.** Leave `apiBase` pointing at the Mac.

```bash
curl -s https://api.example.com/api/signup -H 'Content-Type: application/json' \
  -d '{"email":"cpu-test@example.com","password":"long test password"}'
curl -s https://api.example.com/api/login -H 'Content-Type: application/json' \
  -d '{"email":"cpu-test@example.com","password":"long test password"}'
```

## Deploy, step by step

You need Node 20+ and a free Cloudflare account. Every command runs in `workers/`.

```bash
cd workers
npm install
npx wrangler login                       # opens the browser once
npx wrangler d1 create daybreak          # prints a database_id
```

1. Paste the printed `database_id` into `wrangler.api.toml` (`[[d1_databases]]`).
2. Create the tables in the real database:
   ```bash
   npx wrangler d1 execute daybreak -c wrangler.api.toml --remote --file schema.sql
   ```
3. Set the admin token, a long random string (it's how you read error reports):
   ```bash
   openssl rand -hex 32                   # copy the output
   npx wrangler secret put ADMIN_TOKEN -c wrangler.api.toml    # paste it
   ```
4. Set `ALLOWED_ORIGINS` in `wrangler.api.toml` to every site that will call this API from *another*
   origin, comma-separated, e.g. `"https://example.com,https://www.example.com,https://you.github.io"`.
   Not needed for pages this Worker serves itself.
5. Deploy:
   ```bash
   npx wrangler deploy -c wrangler.api.toml
   ```
   It prints `https://daybreak-api.<your-subdomain>.workers.dev`. Check it:
   `curl https://daybreak-api.<your-subdomain>.workers.dev/api/health` → `{"ok":true,...}`.
6. Do the CPU check above.
7. Custom domain, once the domain's DNS is on Cloudflare: use the dashboard (Workers & Pages →
   daybreak-api → Settings → Domains & Routes → Add → Custom domain). Not a `routes` line in
   `wrangler.api.toml`: in CI, wrangler replaces conflicting DNS records without asking.
   * `api.example.com`: API only. The app stays wherever it is.
   * `example.com`: app and API on one hostname. `wrangler deploy` uploads `www/` (copied into
     `public/` by `scripts/prepare-assets.mjs`, which also writes the security headers).

Logs: `npx wrangler tail -c wrangler.api.toml`, or the dashboard (observability is on in `wrangler.api.toml`).

### Local development (no account needed)

```bash
npm run db:init:local       # creates the tables in .wrangler/state
npm run dev                 # http://127.0.0.1:8787 serves the app and /api
```

**A database made from an earlier `schema.sql` is not protected against account id reuse.** Its
`users.id` lacks `AUTOINCREMENT`, so a deleted account's id can go to the next signup, and a request
already under way for the old account can then write into the new one. Running `schema.sql` again
doesn't change an existing table. To fix a local database, delete `.wrangler/state` and run
`npm run db:init:local` (this erases its data; to keep it, first
`node scripts/export-to-mac.mjs --local dump.json`, then load it back with `import-from-mac.mjs`).
A deployed database made that way would need the same: export, create a new one, import.

## Point the app at it

`www/config.js` decides where the app sends API calls:

| Where the app is served from | `apiBase` |
|---|---|
| The fallback Worker serves app and API | `''` (same origin) |
| The static `daybreak` Worker or the Mac, API on the fallback Worker | `'https://api.example.com'` (add the app's origin to `ALLOWED_ORIGINS`) |
| Production: static app, API on the Mac | `'https://sat-api.constantinodev.com'` |

If the Worker serves the app but `www/config.js` points somewhere else, override it in the copy
the Worker serves without touching `www/`:

```bash
DAYBREAK_API_BASE='' npx wrangler deploy -c wrangler.api.toml
```

## Switching between the Mac and Workers

Both backends speak the same API but keep **separate databases**. Moving means moving the data, then
changing `apiBase`. Sessions aren't moved, so each student logs in once on the new backend with the
same password. Their progress lives in the browser too, and the next
sync merges it.

On the Mac, `app.py` runs as the `_daybreak` account (`deploy/README.md`). In a root shell in
`/usr/local/daybreak`, set this up first:

```bash
D="/Library/Application Support/Daybreak"
app() { sudo -u _daybreak -H /usr/bin/python3 /usr/local/daybreak/server/app.py --env-file "$D/env" "$@"; }
```

**Mac → Workers**

```bash
app export "$D/backups/export.json"
node workers/scripts/import-from-mac.mjs "$D/backups/export.json" --out ~/import.sql
cd workers && npx wrangler d1 execute daybreak -c wrangler.api.toml --remote --file ~/import.sql
rm "$D/backups/export.json" ~/import.sql     # they contain password hashes
```

Then set `apiBase` to the Worker and push. `import-from-mac.mjs` follows `server/app.py import`:
users are matched by email, an account that already exists in D1 keeps its own password and progress,
reports keep their `clientId`, and running the same file twice changes nothing. Add `--replace` to
wipe D1 first. D1 refuses SQL statements over 100 KB, so large progress blobs go in as several
statements. It warns about:

* a progress blob over 2 MB (D1's limit for one value): skipped, it stays on the Mac;
* a hash with more than 100,000 iterations (only from early builds of `app.py`): Workers can't check
  it, so reset that password with `app reset-password <email>` before exporting,
  or with `node scripts/reset-password.mjs --remote <email>` after.

**Workers → Mac**

```bash
(cd workers && node scripts/export-to-mac.mjs --remote ~/daybreak-export.json)
sudo -u _daybreak tee "$D/backups/export.json" < ~/daybreak-export.json >/dev/null    # run from the repo root
app import "$D/backups/export.json"
rm ~/daybreak-export.json "$D/backups/export.json"
```

`export-to-mac.mjs` writes the same `daybreak-export` v1 file that `app.py export` does. Worker-made
hashes (100,000 iterations, or whatever `PBKDF2_ITERATIONS` was) verify on the Mac unchanged.

**Fallback without moving data.** If the Mac is down for a day and you just want the app to keep
working, you can point `apiBase` at the Worker without moving anything. Students would need new
accounts there, and a later move back would treat them as different accounts unless you import.
Practice works without any API: the app is offline-first, and reports wait in the browser's queue.

## Day-to-day admin (the `app.py` CLI equivalents)

```bash
T=<your ADMIN_TOKEN>
curl -s -H "Authorization: Bearer $T" 'https://api.example.com/api/admin/reports'            # open reports
curl -s -H "Authorization: Bearer $T" 'https://api.example.com/api/admin/reports?status=all'
npx wrangler d1 execute daybreak -c wrangler.api.toml --remote --command "UPDATE reports SET status='resolved' WHERE id=12"
node scripts/reset-password.mjs --remote kid@example.com       # new password on stdin; logs out all devices
npx wrangler d1 export daybreak -c wrangler.api.toml --remote --output backup.sql   # a full SQL backup
npx wrangler d1 time-travel restore daybreak -c wrangler.api.toml --timestamp 2026-12-20T10:00:00Z   # undo (last 7 days)
```

## Settings (`[vars]` in `wrangler.api.toml`)

| Variable | Default | Same as in app.py? |
|---|---|---|
| `ALLOWED_ORIGINS` | empty | yes |
| `ADMIN_TOKEN` (secret) | empty → admin API returns 404 | yes |
| `TOKEN_TTL_DAYS` | 90 | yes |
| `MAX_PROGRESS_BYTES` | 1,900,000 (max 2,000,000) | same default as app.py; D1 can't store more than 2 MB in one value |
| `RATE_LIMIT_LOGIN` / `_SIGNUP` / `_REPORT` | `10/300`, `5/3600`, `20/3600` | yes |
| `PBKDF2_ITERATIONS` | 100000 (10,000–100,000) | app.py is fixed at 100,000 |

Client IPs come from `CF-Connecting-IP`, which Cloudflare sets on every request (app.py's `TRUST_PROXY`).

## Differences from `server/app.py`

Checked by `npm run test:e2e`, which runs one scripted conversation (46 steps) against both and
compares every status, error code, JSON key set and CORS/security header. Known differences:

* **Progress size:** none any more. Both default to a 1.9 MB cap (D1 value limit), and the client
  gzips its upload and trims the oldest question-log sessions from the uploaded copy to stay under
  it (see `server/API.md`).
* **Rate limits** live in D1 (a Worker has no memory between requests) as a sliding window
  approximation: the current minute-window plus a decaying share of the previous one. Same limits,
  same 429 body and `Retry-After`; the exact `Retry-After` number can differ by a few seconds.
* **`/api/health`** adds `"backend": "workers"` so you can see which one answered. The front end
  ignores extra fields.
* **Chunked bodies:** 411 when a `Transfer-Encoding` header arrives, like app.py. If Cloudflare's edge
  ever re-chunks a body, the size cap is still enforced while reading.
* **Methods** other than GET/HEAD/POST/PUT/DELETE/OPTIONS on a known path get a JSON 405; app.py's
  stock `http.server` answers 501.
* **Static files:** with `[assets]`, Cloudflare serves `www/` with its own caching (ETag,
  revalidate) and the headers from `public/_headers`; unknown paths are 404 as on the Mac.

## Tests

```bash
npm test             # 44 vitest tests inside workerd + a hash cross-check against Python's hashlib
npm run test:e2e     # Worker (wrangler dev --local) vs server/app.py, plus both migration directions
```

`npm test` covers signup/login/logout, expiry, deletion, the progress round-trip, stale writes, size
limits (413, including chunked), excluded keys, reports and dedupe, the admin list, every rate limit,
CORS and preflight, security headers, routing, verifying hashes made by Python's `hashlib.pbkdf2_hmac`
(the API.md test vector and a Unicode one), and re-hashing when `PBKDF2_ITERATIONS` changes.
`test:e2e` needs `server/app.py` (or `PY_SERVER=/path/to/app.py`) and python3.

Neither touches Cloudflare. They can't show the CPU limit or the real network, so the
after-deploy check above is still needed.

## Keeping the two in step

`server/API.md` is the contract and `server/app.py` the reference. When either changes, update
`src/api.js` (and `schema.sql` if a table changed), then run `npm test && npm run test:e2e`. The e2e
run will name any request where the two answer differently.
