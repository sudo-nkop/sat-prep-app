# Daybreak on Cloudflare Workers

Two configs, two Workers, both in production:

* `wrangler.toml`: the `daybreak` Worker serves the static app on sat.constantinodev.com and nothing
  else: no API code, no D1. `/api/*` there is a 404.
* `wrangler.api.toml`: the `daybreak-api` Worker holds student accounts, sync and error reports in D1,
  at `https://sat-api.constantinodev.com/api/*`. It does what `server/app.py` does, with the same
  bodies, status codes, tokens, password hashes, CORS and security headers (`server/API.md`).

This is for now. The accounts move to the owner's Mac later: `deploy/README.md`, "Switch from
Cloudflare to the Mac".

The rest of this file is about `daybreak-api`, except the next section.

## Static app deploys (sat.constantinodev.com)

Cloudflare Workers Builds deploys the `daybreak` Worker on every push to `main`. Its settings are in
the dashboard (Workers & Pages → daybreak → Settings → Builds): root directory `workers`, build
command empty, deploy command `npx wrangler deploy`, production branch `main`. The custom domain is
under Domains & Routes. Don't add a D1 binding to this Worker.

```
workers/
  wrangler.toml       production: static app only
  wrangler.api.toml   accounts API: D1 binding and settings
  src/index.js        Worker entry point (only the default export: workerd requires that)
  src/api.js          all the API logic, a port of server/app.py
  src/crypto.js       PBKDF2 hashes in app.py's format, tokens
  schema.sql          D1 tables: the same five as app.py, plus rate_limits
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

**This has not been load-tested on Cloudflare.** The local test runtime (workerd under `wrangler dev`
and vitest) does not enforce the CPU limit. So, right after the first deploy:

1. Sign up a test account and log in 5–10 times (in the app, or with the `curl` below).
2. If you ever get **error 1102 "Worker exceeded CPU time limit"** or a 503, or the dashboard
   (Workers & Pages → daybreak-api → Metrics → CPU time) shows signup/login near 10 ms, use one of these:

   * **Fewer iterations (free).** Set `PBKDF2_ITERATIONS = "50000"` in `wrangler.api.toml` (or lower;
     the floor is 10,000) and deploy again. New hashes use the new count, and every existing hash is
     re-hashed to it the next time that person logs in. Hashes keep their count inside them
     (`pbkdf2_sha256$50000$…`), and `server/app.py` reads the count from the string, so they still
     work on the Mac. This is weaker against someone who steals the database, and only that case.
   * **Workers Paid ($5/month).** Up to 30 s CPU per request; keep 100,000.
   * **Move to the Mac** (`deploy/README.md`).

```bash
curl -s https://sat-api.constantinodev.com/api/signup -H 'Content-Type: application/json' \
  -d '{"email":"cpu-test@example.com","password":"long test password","birth":"2000-01"}'
curl -s https://sat-api.constantinodev.com/api/login -H 'Content-Type: application/json' \
  -d '{"email":"cpu-test@example.com","password":"long test password"}'
```

## How `daybreak-api` deploys

Workers Builds deploys it on every push to `main` (Workers & Pages → daybreak-api → Settings →
Builds): root directory `workers`, deploy command `npx wrangler deploy -c wrangler.api.toml`.

The public address is a **route**, `sat-api.constantinodev.com/api/*`, made in the dashboard
(Settings → Domains & Routes → Add → Route, zone `constantinodev.com`). The proxied DNS record for
`sat-api` points at the Mac's tunnel and stays: the route takes `/api/*` before it gets there. Don't
add a Custom Domain for `sat-api`, and don't put `route` or `routes` in `wrangler.api.toml`.
`workers_dev` and `preview_urls` are off, so there is no `*.workers.dev` address.

Set up once (Node 22.19 or later, in `workers/`, after `npm ci` and `npx wrangler login`):

1. `npx wrangler d1 create daybreak`, and put the printed `database_id` in `wrangler.api.toml`.
2. Create the tables: `npm run db:init:remote`.
3. Set the admin token, a long random string (`openssl rand -hex 32`), which deploys keep:
   `npx wrangler secret put ADMIN_TOKEN -c wrangler.api.toml`.
4. Connect the repository in Workers Builds with the settings above, then add the route.
5. Check `curl https://sat-api.constantinodev.com/api/health` → `{"ok":true,...,"backend":"workers"}`,
   and do the CPU check above.

## Password-reset emails

They go out through [Resend](https://resend.com) (free: 3,000 a month, 100 a day). Until this is done the
app tells students to send a report instead, and nothing else changes.

1. Create the `password_resets` table in the live database: `npm run db:init:remote` (every statement is
   `IF NOT EXISTS`, so it leaves the rest alone).
2. In Resend, add the domain `mail.constantinodev.com` and put the DNS records it shows in Cloudflare.
   Leave open and click tracking off: the privacy policy says there are no trackers.
3. Make an API key that can only send from that domain, and store it:
   `npx wrangler secret put RESEND_API_KEY -c wrangler.api.toml`.
4. Ask for a reset in the app with your own account.

`MAIL_FROM` and `APP_URL` are in `wrangler.api.toml`. Failed emails show in `npx wrangler tail -c wrangler.api.toml`.

## Error reports

With the `ADMIN_TOKEN` from step 3:

```bash
T=<your ADMIN_TOKEN>
curl -s -H "Authorization: Bearer $T" 'https://sat-api.constantinodev.com/api/admin/reports'            # open reports
curl -s -H "Authorization: Bearer $T" 'https://sat-api.constantinodev.com/api/admin/reports?status=all&limit=1000'
npx wrangler d1 execute daybreak -c wrangler.api.toml --remote --command "UPDATE reports SET status='resolved' WHERE id=12"
```

Each report has `id`, `createdAt` (ms), `questionId`, `reason`, `message`, `email` and `status`. A 404
"Admin API is off" means the secret isn't set. These are students' reports. Server crashes are
different: see them with `npx wrangler tail -c wrangler.api.toml`, or in the dashboard (observability
is on).

### Local development (no account needed)

```bash
npm run db:init:local       # creates the tables in .wrangler/state
DAYBREAK_API_BASE='' npm run dev    # http://127.0.0.1:8787 serves the app and /api
```

Without `DAYBREAK_API_BASE=''` the local page calls the production API, which refuses it (CORS).

**A database made from an earlier `schema.sql` is not protected against account id reuse.** Its
`users.id` lacks `AUTOINCREMENT`, so a deleted account's id can go to the next signup, and a request
already under way for the old account can then write into the new one. Running `schema.sql` again
doesn't change an existing table. To fix a local database, delete `.wrangler/state` and run
`npm run db:init:local` (this erases its data; to keep it, first
`node scripts/export-to-mac.mjs --local dump.json`, then load it back with `import-from-mac.mjs`).
A deployed database made that way would need the same: export, create a new one, import.

## Point the app at it

`www/config.js` sets `apiBase: 'https://sat-api.constantinodev.com'`, which is this Worker now and the
Mac later, so the switch needs no front-end change. To make a Worker-hosted copy of the app use its own
`/api` without touching `www/`, set `DAYBREAK_API_BASE=''` (above).

## Switching between the Mac and Workers

Both backends speak the same API but keep **separate databases**. Sessions aren't moved, so each
student logs in once on the new backend with the same password. **Block writes while you move**, or
students' devices delete progress that only the old database has. The full steps from here to the Mac,
and back, are in `deploy/README.md`, "Switch from Cloudflare to the Mac".

`import-from-mac.mjs` (Mac → Workers) follows `server/app.py import`: users are matched by email, an
account that already exists in D1 keeps its own password and progress, reports keep their `clientId`,
and running the same file twice changes nothing. `--replace` wipes D1 first, which going back from the
Mac needs. D1 refuses SQL statements over 100 KB, so large progress blobs go in as several statements.
It warns about:

* a progress blob over 2 MB (D1's limit for one value): skipped, it stays on the Mac;
* a hash with more than 100,000 iterations (only from early builds of `app.py`): Workers can't check
  it, so reset that password with `app.py reset-password <email>` before exporting,
  or with `node scripts/reset-password.mjs --remote <email>` after.

`export-to-mac.mjs` (Workers → Mac) writes the same `daybreak-export` v1 file that `app.py export`
does. Worker-made hashes (100,000 iterations, or whatever `PBKDF2_ITERATIONS` was) verify on the Mac
unchanged.

## Day-to-day admin (the `app.py` CLI equivalents)

```bash
node scripts/reset-password.mjs --remote kid@example.com       # new password on stdin; logs out all devices
npx wrangler d1 export daybreak -c wrangler.api.toml --remote --output backup.sql   # a full SQL backup
npx wrangler d1 time-travel restore daybreak -c wrangler.api.toml --timestamp 2026-12-20T10:00:00Z   # undo (last 7 days)
```

## Settings (`[vars]` in `wrangler.api.toml`)

| Variable | Default | Same as in app.py? |
|---|---|---|
| `ALLOWED_ORIGINS` | `https://sat.constantinodev.com` | yes |
| `ADMIN_TOKEN` (secret) | empty → admin API returns 404 | yes |
| `TOKEN_TTL_DAYS` | 90 | yes |
| `MAX_PROGRESS_BYTES` | 1,900,000 (max 2,000,000) | same default as app.py; D1 can't store more than 2 MB in one value |
| `RATE_LIMIT_LOGIN` / `_SIGNUP` / `_REPORT` | `10/300`, `5/3600`, `20/3600` | yes |
| `RATE_LIMIT_FORGOT` | `5/3600` | yes |
| `RESEND_API_KEY` (secret), `MAIL_FROM`, `APP_URL` | no key → no reset emails | yes |
| `PBKDF2_ITERATIONS` | 100000 (10,000–100,000) | app.py is fixed at 100,000 |

Client IPs come from `CF-Connecting-IP`, which Cloudflare sets on every request (app.py's `TRUST_PROXY`).

## Differences from `server/app.py`

Checked by `npm run test:e2e`, which runs one scripted conversation (50 steps) against both and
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
npm test             # 61 vitest tests inside workerd + a hash cross-check against Python's hashlib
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
