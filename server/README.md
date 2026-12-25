# Daybreak server

`app.py` is one file, Python 3.8+ standard library only (`http.server` + `sqlite3`), so it runs on
the `/usr/bin/python3` that comes with the macOS command-line tools. It serves `www/` and a JSON API.

```bash
python3 server/app.py --port 8800          # http://127.0.0.1:8800/
python3 -m unittest discover -s server -v  # tests
```

## Configuration

Flags win over environment variables. `--env-file` (or `DAYBREAK_ENV_FILE`) loads `KEY=VALUE`
lines first; variables already set in the environment are kept.

| Variable | Flag | Default | Meaning |
|---|---|---|---|
| `HOST` | `--host` | `127.0.0.1` | Bind address. Keep it local behind a tunnel. |
| `PORT` | `--port` | `8765` | Port. |
| `DB_PATH` | `--db` | `server/data/daybreak.sqlite3` | SQLite file (created, mode 600). |
| `STATIC_DIR` | `--static` | `www/` | Directory served at `/`. |
| `ALLOWED_ORIGINS` | `--allowed-origins` | empty | Comma-separated origins allowed by CORS, e.g. `https://example.com,https://www.example.com`. |
| `ADMIN_TOKEN` | | empty | Bearer token for `/api/admin/reports`. Empty turns the admin API off. |
| `TRUST_PROXY` | | `0` | `1` behind Cloudflare Tunnel / Tailscale: rate limits use `CF-Connecting-IP` or the last `X-Forwarded-For` hop. |
| `TOKEN_TTL_DAYS` | | `90` | Login token lifetime. |
| `MAX_PROGRESS_BYTES` | | `1900000` | Largest accepted progress upload, the same as the Workers backend (D1 stores at most 2 MB per value). Other bodies are capped at 16 KB. |
| `RATE_LIMIT_LOGIN` | | `10/300` | Login attempts per IP per window (seconds); twice that per email. |
| `RATE_LIMIT_SIGNUP` | | `5/3600` | Signups per IP. |
| `RATE_LIMIT_FORGOT` | | `5/3600` | Password-reset emails asked for, per IP and per email. |
| `RESEND_API_KEY`, `MAIL_FROM`, `APP_URL` | | empty | Password-reset emails, sent with [Resend](https://resend.com). `MAIL_FROM` is like `Conti's Review <no-reply@mail.example.com>` on a domain verified there; `APP_URL` is where the app is, for the link. Off until all three are set. |
| `RATE_LIMIT_REPORT` | | `20/3600` | Error reports per IP. |
| `LOG_FILE` | | empty | The file that standard error already goes to (launchd's `StandardErrorPath`). At 5 MB it becomes `<name>.1`, replacing the previous one, and a new file starts. Empty: no limit. |
| `LOGIN_BACKUPS` | | `0` | `1` backs up the database to `backups/` next to it after a login, signup or logout, at most every 5 minutes, and keeps the newest 20. The Mac installer turns it on. |

## API

All bodies are JSON. Authenticated calls send `Authorization: Bearer <token>`.

| Method and path | Body | Returns |
|---|---|---|
| `GET /api/health` | | `{ok, name, version, time}` |
| `POST /api/signup` | `{email, password, birth}` (8+ chars; `birth` is `YYYY-MM`, 13 or older, not stored) | `201 {token, user}`; `409` if the email exists |
| `POST /api/login` | `{email, password}` | `{token, user}`; `401` on a bad match |
| `POST /api/logout` | | revokes the token |
| `POST /api/password/forgot` | `{email}` | `{ok}` whether or not there is an account; `503 mail_off` if email isn't set up |
| `POST /api/password/reset` | `{token, password}` | `{ok, email}`; ends every login and reset link |
| `GET /api/account` | | `{user: {email, createdAt, entitlements, progress}}` |
| `DELETE /api/account` | `{password}` | deletes the user, tokens, progress and their error reports (also logged-out ones with the same email) |
| `GET /api/progress` | | `{data, updatedAt}` (`data` is `null` before the first upload) |
| `PUT /api/progress` | `{data, baseUpdatedAt}` | `{updatedAt}`; `409 stale` if `baseUpdatedAt` isn't the stored version |
| `POST /api/report` | `{reason, questionId?, skill?, section?, message?, email?, clientId?, appVersion?}` | `201 {id}`; a repeated `clientId` returns the first id |
| `GET /api/admin/reports?status=open\|resolved\|all&limit=200` | Bearer `ADMIN_TOKEN` | `{reports, count}` |

`reason` is one of `wrong-answer`, `typo`, `unclear`, `explanation`, `other`, `app-bug`.

`data` for progress is `{v: 1, keys: {"sat-app:...": "<raw localStorage string>"}, stamps: {key: ms}}`, or the same JSON gzipped and base64'd as `{v: 1, encoding: "gzip+base64", gz, rawBytes}`. The server stores it as is; see `API.md`.
The server stores it as given; the merge happens in the browser (`www/js/account.js`), which
downloads, merges and uploads with `baseUpdatedAt` so two devices can't overwrite each other.

`users.entitlements` is a JSON column (`{"plan": "free", "earlyAccess": true, "pass": null}` today),
ready for a payment webhook to set a Test-Date Pass later.

## Security notes

- Passwords: PBKDF2-HMAC-SHA256, 16-byte random salt per user, 100,000 iterations (the Cloudflare Workers maximum, so hashes move between backends),
  stored as `pbkdf2_sha256$iterations$salt$hash`. Unknown emails still run a hash, so timing doesn't reveal accounts.
- Tokens: 32 random bytes; only their SHA-256 is stored; expire after `TOKEN_TTL_DAYS`.
- Responses carry a CSP, `nosniff`, `frame-ancestors 'none'`, `Referrer-Policy`, and `no-store` on the API.
- At most 128 connections at once. When full, a new one replaces one that is waiting for its visitor (idle ones first,
  then the address holding the most, then the longest wait), so holding connections open can't lock others out.
- Log lines about requests are cut to 500 characters, without control characters.
- Static serving refuses dotfiles, directory listings and paths outside `STATIC_DIR`.

## CLI

```bash
python3 server/app.py reports [--all] [--json]   # list open (or all) error reports
python3 server/app.py resolve <id> [--reopen]
python3 server/app.py reset-password <email>     # prompts; --password-stdin for scripts; logs out all devices
python3 server/app.py backup <dest.sqlite3>      # consistent, checked copy while the server runs
python3 server/app.py backup --daily             # the same, to backups/ next to the database; keeps the newest 14
```

`offsite.py` keeps encrypted copies of the backups in Cloudflare R2: see `deploy/README.md`.

On the Mac, run these as the `_daybreak` account with the installed env file; the exact command is in `deploy/README.md`.
Deployment: see `deploy/README.md`.
