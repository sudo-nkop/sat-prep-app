# Daybreak API contract (v1)

This is the contract between the front end (`www/js/account.js`) and any backend. The reference
implementation is `server/app.py` (Python stdlib + SQLite); a Cloudflare Workers + D1 port must
behave identically so the front end only changes `apiBase` in `www/config.js`.

## General rules

* Base path: every endpoint lives under `/api/`. A trailing slash on the path is ignored; the query
  string is ignored except where noted.
* Requests with a body send `Content-Type: application/json` and a `Content-Length`. Chunked bodies
  (`Transfer-Encoding` present) get **411**. An empty body counts as `{}`. A body that isn't JSON, or
  JSON that isn't an object, gets **400** (`bad_request`). So does a `Content-Length` that isn't only
  digits, on any request (Workers check it only where the body is read).
* Body size limits: **16 KiB** (16,384 bytes) for every endpoint except `PUT /api/progress`, which
  allows `MAX_PROGRESS_BYTES` (default **1,900,000** bytes, the same on both backends because
  Cloudflare D1 can't store a value over 2 MB). Over the limit: **413** (`too_large`),
  checked against `Content-Length` before reading.
* Time limit, `server/app.py` only (on Workers, Cloudflare handles slow connections): the body must arrive
  within 30 s plus 1 s per 32 KiB of `Content-Length`, else **408** (`timeout`) "The connection is too slow.
  Try again." That is 88 s for the largest progress upload, so 22 KB/s (180 kbit/s) is enough. Any answer
  given without reading the whole body says `Connection: close`, and the connection is closed.
* Every response body is JSON: `Content-Type: application/json; charset=utf-8`.
* Every API response carries `Cache-Control: no-store`.
* Auth: `Authorization: Bearer <token>`. Missing, unknown or expired token on an endpoint that needs
  auth: **401** `{"error":"Log in again to continue.","code":"unauthorized"}`.
* Times in API JSON are **milliseconds since the epoch** (JavaScript `Date.now()`), integers.

### Error body

Every non-2xx response:

```json
{ "error": "Human-readable sentence shown to the student.", "code": "machine_code" }
```

| Status | `code` values |
|---|---|
| 400 | `bad_request`, `bad_email`, `weak_password`, `bad_password`, `bad_reason`, `empty`, `bad_birth`, `bad_token` |
| 401 | `unauthorized`, `bad_credentials` |
| 403 | `bad_credentials` (wrong password on account deletion), `too_young` |
| 404 | `not_found` (unknown endpoint, or admin API disabled) |
| 405 | `method_not_allowed` (known path, wrong method) |
| 408 | `timeout` (`server/app.py` only) |
| 409 | `email_taken`, `stale` |
| 411 | `length_required` |
| 413 | `too_large` |
| 429 | `rate_limited` (+ `Retry-After: <seconds>` header) |
| 500 | `server_error` (message is always `"Server error."`) |
| 503 | `mail_off` |

The front end shows `error` to the student and branches only on `status` and on `code` values
`email_taken`, `stale`, `too_young`, `bad_token` and `mail_off`.

### Rate limits

Sliding window, per key; in memory in `server/app.py`, in D1 on Workers. Over the limit: **429**, header `Retry-After: <s>` (integer ≥ 1),
body `{"error":"Too many attempts. Try again in <s> seconds.","code":"rate_limited"}`.

| Bucket | Key | Default limit | Env var | When counted |
|---|---|---|---|---|
| signup | client IP | 5 per 3600 s | `RATE_LIMIT_SIGNUP` (`count/seconds`) | every `POST /api/signup`, before the body is read |
| login-ip | client IP | 10 per 300 s | `RATE_LIMIT_LOGIN` | every `POST /api/login`, before the body is read |
| login-email | SHA-256 of the lower-cased email | 2× login count per same window (20 per 300 s) | — | after the body is read |
| forgot-ip | client IP | 5 per 3600 s | `RATE_LIMIT_FORGOT` | every `POST /api/password/forgot`, before the body is read |
| forgot-email | SHA-256 of the lower-cased email | same as forgot-ip | `RATE_LIMIT_FORGOT` | after the body is read, whether or not the account exists |
| reset | client IP | same as login-ip | `RATE_LIMIT_LOGIN` | every `POST /api/password/reset`, before the body is read |
| report | client IP | 20 per 3600 s | `RATE_LIMIT_REPORT` | every `POST /api/report`, before the body is read |
| delete | login session | same as login-ip | `RATE_LIMIT_LOGIN` | every `DELETE /api/account` with a valid token and JSON body, before the password is checked |
| admin | client IP | 20 per 300 s | — | only failed admin-token attempts |

Client IP: the socket address, or with `TRUST_PROXY=1` the `CF-Connecting-IP` header, else the last
hop of `X-Forwarded-For`. (On Workers use `CF-Connecting-IP`.)
`delete` counts per login session, not per account, so that someone holding a stolen token can't use up the
owner's tries: the owner can log in again and delete from there. A new session needs the password.
`server/app.py` counts at most 100,000 keys per bucket, and forgets a key once its window has passed. While a
bucket is full, keys it doesn't hold yet get **429** until one is forgotten; those it holds go on as usual.
The cost: someone who can send from 100,000 addresses (at the default limits, 10,000 are enough to fill `login-email`;
an IPv6 /48 holds 65,536 of them) can keep everyone else from logging in, signing up or reporting for as long as they
go on, and for up to one window after that. Devices already logged in keep syncing.
Rate limits count an IPv4 address (IPv4-mapped IPv6 included) or an IPv6 /64; values that don't parse share one limit.

### CORS

Only `/api/*` responses get CORS headers. `ALLOWED_ORIGINS` is a comma-separated list of exact
origins (`https://example.com,https://www.example.com`; trailing slashes stripped; `*` allows any).

* Any API response to a request whose `Origin` is allowed: `Access-Control-Allow-Origin: <that origin>`
  and `Vary: Origin`. Disallowed or absent origin: no CORS headers (the request is still processed).
* `OPTIONS /api/<anything>`: **204**, empty body, and if the origin is allowed also
  `Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS`,
  `Access-Control-Allow-Headers: Content-Type, Authorization`, `Access-Control-Max-Age: 600`.
* No cookies are used; never send `Access-Control-Allow-Credentials`.

### Tokens and passwords

* Token: 32 random bytes, URL-safe base64 **without padding** (43 chars). Returned once; the database
  stores only `sha256(token_ascii)` as lowercase hex in `sessions.token_hash`.
  Example: token `example-token` → `4d1566a1d7df42a8517456d60ea06ed284e535cfe4c956aa6ee172dbcdf945f7`.
* Lifetime: `TOKEN_TTL_DAYS` (default **90 days**) from issue; not extended on use. Each successful
  authenticated request sets `sessions.last_used_at`. Expired rows are deleted whenever a token is issued.
* Passwords: 8–256 characters (any). Hash = PBKDF2-HMAC-SHA256, **100,000** iterations, 16 random salt
  bytes, 32-byte derived key, stored as `pbkdf2_sha256$<iterations>$<salt_b64>$<hash_b64>` with
  **standard** base64 (with padding). Verify with the iteration count from the string; compare in
  constant time. Test vector: password `correct horse`, salt bytes `00 01 … 0f` →
  `pbkdf2_sha256$100000$AAECAwQFBgcICQoLDA0ODw==$V/LC8HOXSNUWQZsGKohGZjI8WD6krhZVBKgfe1PGKgk=`
* Login with an unknown email still runs one PBKDF2 (against a dummy hash) so timing doesn't reveal
  which emails exist.
* Emails: trimmed, lower-cased, must match `^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,63}$` and be ≤ 254
  chars. Uniqueness is case-insensitive.

## Endpoints

### `GET /api/health`

No auth. **200** `{"ok": true, "name": "Conti's Review", "version": "2.0.0", "time": 1797901509105}`.
The front end treats the API as reachable only if this returns JSON with `ok: true`.

### `POST /api/signup`

Body `{"email": "a@b.co", "password": "8+ chars", "birth": "YYYY-MM"}`. Rate limit `signup` first.

`birth` is checked before the rest and never stored or logged. Accounts are for people aged 13 or older. The
day isn't asked, so someone counts as 13 from the month after their 13th birthday (UTC). The app makes the
same check first and sends nothing when it fails.

* **201** `{"token": "<token>", "user": User}`
* **400** `bad_birth` (missing, malformed, in the future or over 120 years ago)
* **403** `too_young` "We can't create an account for you. You can keep practicing without one."
* **400** `bad_email` "Enter a valid email address." · `weak_password` "Use a password of at least 8
  characters." (missing, not a string, or < 8) · `bad_password` "That password is too long." (> 256)
* **409** `email_taken` "An account with that email already exists. Log in instead."

New users get `entitlements = {"plan":"free","earlyAccess":true,"pass":null}`.

`User` object (also used by login and account):

```json
{ "email": "a@b.co", "createdAt": 1797901515000,
  "entitlements": { "plan": "free", "earlyAccess": true, "pass": null } }
```

`createdAt` = `users.created_at * 1000`. `entitlements` = defaults above overlaid with the stored JSON.

#### Entitlements

```json
{ "plan": "pass", "earlyAccess": false,
  "pass": { "until": "2027-03-06", "kind": "test-date", "orderId": "ord_123" } }
```

| Field | Type | Meaning |
|---|---|---|
| `plan` | `"free"` \| `"pass"` | Informational; the app decides from `pass` and `earlyAccess`. |
| `earlyAccess` | bool | `true` while early access lasts: the app applies no free limits. Default `true` until launch day (see `docs/LAUNCH_TODO.md`). |
| `pass` | `null` or object | A Test-Date Pass. `until` is the last day it covers (`YYYY-MM-DD`, the test date); the app treats it as active while `until` ≥ the device's local date. `kind` is always `"test-date"`. `orderId` is the payment provider's order id, or `manual-<until>` for an admin grant. |

Stored JSON that isn't an object counts as `{}`; missing fields take the defaults. Both backends
build these with the same helpers (`entitlements_of` / `with_pass` / `without_pass` in `server/app.py`,
`entitlementsOf` / `withPass` / `withoutPass` in `workers/src/api.js`). No endpoint changes them yet;
a payment webhook will call `with_pass` on purchase and `without_pass` on refund or chargeback.

Admin commands (no HTTP endpoint):

```sh
python3 server/app.py grant-pass kid@example.com 2027-03-06 [--order ord_123]   # pass through the end of that day
python3 server/app.py revoke-pass kid@example.com                               # back to free
python3 server/app.py early-access kid@example.com off                          # free limits apply to this account
# Workers + D1:
cd workers && node scripts/grant-pass.mjs --remote kid@example.com 2027-03-06 [--order ord_123]
cd workers && node scripts/grant-pass.mjs --remote --revoke kid@example.com
cd workers && node scripts/grant-pass.mjs --remote --early-access off kid@example.com
```

The app reads entitlements from the login response and refreshes them from `GET /api/account` when
it opens while logged in and when the Account page is shown.

### `POST /api/login`

Body `{"email", "password"}` (email lower-cased/trimmed; no format check; password truncated to 256).
Rate limits `login-ip` then `login-email`.

* **200** `{"token": "<token>", "user": User}` and `users.last_login_at = now (s)`
* **401** `bad_credentials` "That email and password don't match an account."

### `POST /api/logout`

Optional bearer token; deletes that session if present. Always **200** `{"ok": true}`.

### `POST /api/password/forgot`

Body `{"email"}`. Emails a link to `<APP_URL>/index.html#reset=<token>` if the address has an account.

* **200** `{"ok": true}` whether or not it has one. The lookup and the email come after the answer, so its
  timing doesn't tell either. A failed email is only logged, without the address.
* **400** `bad_email`
* **503** `mail_off` until `RESEND_API_KEY`, `MAIL_FROM` and `APP_URL` are all set. The app then tells the
  student to send a report instead.

The token is made like a login token and only its SHA-256 is stored (`password_resets`). It works for one hour.
`APP_URL` is configuration on purpose: a link built from the request's `Host` could point to another site.

### `POST /api/password/reset`

Body `{"token", "password"}`. No login needed.

* **200** `{"ok": true, "email": "<the account's>"}`. In one transaction: the new password is stored, every
  login session of the account ends, and so does every reset link it has. The app then asks for a login.
* **400** `bad_token` "This link has expired or was already used. Ask for a new one." (checked first) ·
  `weak_password` · `bad_password` (these two don't use up the link)

### `GET /api/account`  (auth)

**200** `{"user": User + {"progress": {"updatedAt": <ms>, "size": <int>} | null}}`

### `DELETE /api/account`  (auth)

Body `{"password": "..."}`. Rate limit `delete`: past it, even the right password gets **429**.

* **200** `{"ok": true}`: deletes the user, their sessions and progress, the reports linked to them,
  and the reports with `user_id = NULL` whose `email` equals the account's (both are stored trimmed
  and lower-cased). Reports linked to another account stay. All in one transaction: if any part
  fails, nothing is deleted (**500**).
* **403** `bad_credentials` "Password is incorrect."

### `GET /api/progress`  (auth)

* **200** `{"data": null, "updatedAt": 0}` before the first upload
* **200** `{"data": <object exactly as uploaded>, "updatedAt": <ms>}`

### `PUT /api/progress`  (auth)

Body `{"data": <object>, "baseUpdatedAt": <ms> | null}`. Size limit `MAX_PROGRESS_BYTES`.

Validation (**400** `bad_request`):

* `data` must be an object → `"\"data\" must be an object."`
* if `data.keys` is present it must be an object → `"\"data.keys\" must be an object."`
* every key of `data.keys` must start with `sat-app:` and must not be `sat-app:auth`,
  `sat-app:report-queue`, or start with `sat-app:sync-` → `"Key '<k>' is not synced."`
* every value of `data.keys` must be a string → `"Values in \"data.keys\" must be strings (raw localStorage values)."`

Then, atomically (one transaction):

* if `baseUpdatedAt` is present and not null and ≠ the stored `updated_at` (0 when none):
  **409** `stale` "Progress changed on another device; sync again."
* else store `data` (compact JSON) with `updated_at = max(now_ms, previous_updated_at + 1)`.
* **200** `{"ok": true, "updatedAt": <ms>, "size": <length of the stored JSON text>}`

#### What clients put in `data`

The server treats `data` as opaque apart from the checks above. The Daybreak client sends one of two
shapes, and must read both:

* **Plain** (browsers without `CompressionStream`, and older clients):
  `{"v": 1, "keys": {"sat-app:...": "<raw localStorage string>"}, "stamps": {"<key>": <ms>}}`
* **Compressed** (current client):
  `{"v": 1, "encoding": "gzip+base64", "gz": "<standard base64 of gzip(UTF-8 JSON of the plain shape)>", "rawBytes": <int>}`.
  It has no `keys`, so the key checks don't apply to it. A server must not try to decode it.

The client keeps each upload under about 1.8 MB. If the compressed form is still bigger, it leaves the
oldest `sat-app:question-log` sessions out of the uploaded copy, oldest first. Nothing is removed on the
device. A new device that downloads that copy starts without those oldest rows. Any other
`encoding` value is an error on the client side.

`size` is informational.

#### What the front end puts in `data` (the server doesn't interpret it)

```json
{ "v": 1,
  "keys":   { "sat-app:history": "<raw localStorage string>", "sat-app:settings": "{...}", "...": "..." },
  "stamps": { "sat-app:history": 1797901515000, "sat-app:plan": 1797901000000 } }
```

`stamps[k]` is when key `k` was last written on a device (ms); a stamp without a key in `keys` is a
deletion. The client downloads, merges (union for history / question log / seen / mastered / deleted /
imported with three-way deletion, last-write-wins by stamp for the rest), writes locally, and uploads
with `baseUpdatedAt` = the `updatedAt` it downloaded; on **409** it repeats.

### `POST /api/report`

Optional bearer token (a valid one links the report to the account; an invalid one is ignored, never 401).
Rate limit `report` first. Body:

```json
{ "reason": "wrong-answer", "questionId": "m-alge-001", "skill": "linear-equations", "section": "math",
  "message": "Key says B, should be C.", "email": "kid@example.com",
  "clientId": "3f9a…", "appVersion": "2.0.0", "createdAt": "2026-12-22T01:00:00.000Z", "difficulty": 2 }
```

* `reason` ∈ `wrong-answer`, `typo`, `unclear`, `explanation`, `other`, `app-bug` → else **400** `bad_reason` "Pick a reason."
* `message`: trimmed, cut to 4,000 chars. `email`: optional; trimmed, lower-cased, same regex as
  accounts → else **400** `bad_email`.
* `reason == "other"` with empty `message` and no `questionId` → **400** `empty` "Tell us what went wrong."
* Stored, cut to length: `questionId` 80, `skill` 80, `section` 20, `clientId` 64, `appVersion` 20, and
  the request's `User-Agent` header 300. Empty strings are stored as NULL. `createdAt` and `difficulty`
  from the client are ignored; `created_at` is the server time.
* The link to the account is read in the same statement that stores the report. If the account is
  deleted while the request is in flight, the report is stored with `user_id = NULL`.
* **201** `{"ok": true, "id": <int>}`
* Same `clientId` already stored (offline queue retry): nothing is inserted;
  **200** `{"ok": true, "id": <existing id>, "duplicate": true}`

### `GET /api/admin/reports?status=open&limit=200`

`Authorization: Bearer <ADMIN_TOKEN>` (constant-time compare).

* `ADMIN_TOKEN` unset/empty: **404** `not_found` "Admin API is off. Set ADMIN_TOKEN to enable it."
* Missing/wrong token: **401** `unauthorized` "Bad admin token." (counts toward the `admin` rate limit)
* `status`: `open` (default), `resolved`, or `all`; any other value filters on that exact status.
  `limit`: 1–1000, default 200 (non-numbers → 200).
* **200** `{"reports": [Report...], "count": <n>}` ordered by `created_at` desc, then `id` desc.

```json
{ "id": 1, "createdAt": 1797901515000, "questionId": "m-1", "skill": null, "section": null,
  "reason": "typo", "message": "x", "email": "kid@example.com", "appVersion": "2.0.0",
  "userAgent": "Mozilla/5.0 …", "status": "open" }
```

`email` = the report's email, or else the linked account's email, or null.

### Anything else

Unknown `/api/...` path: **404** `not_found` "No such endpoint." Known path with another method:
**405** `method_not_allowed` "Method not allowed."

## Database schema (SQLite / D1)

Seconds for `users.*_at`, `sessions.*`, `reports.created_at`; milliseconds for `progress.updated_at`.

```sql
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER,
  entitlements  TEXT NOT NULL DEFAULT '{}'   -- JSON; a payment webhook will write here
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id);
CREATE TABLE IF NOT EXISTS progress (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data       TEXT NOT NULL,
  updated_at INTEGER NOT NULL,             -- ms since epoch
  size       INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  id          INTEGER PRIMARY KEY,
  client_id   TEXT UNIQUE,                 -- lets offline clients retry without duplicates
  created_at  INTEGER NOT NULL,
  question_id TEXT,
  skill       TEXT,
  section     TEXT,
  reason      TEXT NOT NULL,
  message     TEXT NOT NULL DEFAULT '',
  email       TEXT,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  app_version TEXT,
  user_agent  TEXT,
  status      TEXT NOT NULL DEFAULT 'open'
);
CREATE INDEX IF NOT EXISTS reports_status ON reports(status, created_at);
```

The Python server opens connections with `PRAGMA foreign_keys=ON` (D1 enforces foreign keys by default).
Account deletion relies on the cascades for sessions, password_resets and progress (a backend without them must
delete those itself) and deletes the reports explicitly: `ON DELETE SET NULL` alone would keep them.

A user id is never reused, not even after `import --replace`, so a request that was authorised before
an account was deleted can't write into a newer one. `server/app.py` upgrades an older database in
place when it first opens it. A D1 database can't be upgraded by re-running `schema.sql`; see
`workers/README.md`.

## Export / import format

`python3 server/app.py export dump.json` writes (mode 600; it contains password hashes):

```json
{
  "format": "daybreak-export",
  "version": 1,
  "exported_at": 1797901515000,
  "users": [
    { "id": 1, "email": "a@b.co", "password_hash": "pbkdf2_sha256$100000$…$…",
      "created_at": 1797901515, "last_login_at": 1797901600,
      "entitlements": { "plan": "free", "earlyAccess": true, "pass": null } }
  ],
  "progress": [
    { "user_id": 1, "data": { "v": 1, "keys": {}, "stamps": {} }, "updated_at": 1797901515000 }
  ],
  "reports": [
    { "id": 1, "client_id": "c1", "created_at": 1797901515, "question_id": "q1", "skill": null,
      "section": null, "reason": "typo", "message": "", "email": null, "user_id": 1,
      "app_version": "2.0.0", "user_agent": "…", "status": "open" }
  ]
}
```

Field names and units are the database columns'; `entitlements` and `progress.data` are JSON objects
(not strings). Sessions and reset links are not exported: students log in again after a move.

`python3 server/app.py import dump.json [--replace]`:

* rejects files whose `format`/`version` don't match, or with a hash not starting `pbkdf2_sha256$`;
* `--replace` empties sessions, progress, reports and users first;
* users are matched by email: an existing account (and its progress) is kept untouched, new ones are
  inserted with fresh ids, and `user_id` references in progress and reports are remapped (to NULL for
  reports whose user was skipped);
* reports are inserted with `INSERT OR IGNORE`, so a repeated `client_id` isn't duplicated;
* everything runs in one transaction. Importing the same file twice changes nothing.
