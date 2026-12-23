# End-to-end checks

Plain Node scripts that drive the real app in headless Chromium with Playwright. No test runner:
each script prints `ok` / `FAIL` lines and exits non-zero if anything failed.

## Setup

Playwright and its Chromium must be installed (`npm i playwright` somewhere on your `NODE_PATH`,
then `npx playwright install chromium`).

Start the real server from the repo root, with relaxed rate limits so the account tests can sign up
many users, and an admin token so the report test can read `/api/admin/reports`:

```sh
ADMIN_TOKEN=qa-admin RATE_LIMIT_SIGNUP=1000/3600 RATE_LIMIT_LOGIN=1000/300 RATE_LIMIT_REPORT=1000/3600 \
  python3 server/app.py --port 8765 --db /tmp/qa.db
```

Then, in another terminal:

```sh
node tests/e2e/onboarding_home.js   # onboarding, home, daily plan, streak
node tests/e2e/practice.js          # practice MC + free response, explanations, report, search,
                                    # cheatsheets, weak topics, drills, timed sections, Endless
node tests/e2e/fulltest.js          # full adaptive test: routing, timer, navigator, resume, review
node tests/e2e/accounts.js          # sign up / log in / sync between two browsers / delete / reports;
                                    # whose progress is on the device: 401, second person, two tabs, full storage
node tests/e2e/reset_age_legal.js   # password reset by email, age check, legal pages (starts its own servers)
node tests/e2e/settings_history.js  # theme, accent contrast, import/export, reset, history, CSV
node tests/e2e/layout.js            # 4 viewports: overflow, overlap, tap targets, focus, keyboard
node tests/e2e/robustness.js        # storage full / blocked / corrupt, 20k log rows, Fast 3G load
node tests/e2e/sandbox.js           # app in a sandboxed iframe (preview link): no modals, no API
node tests/e2e/content_check.js     # render scan of every question + random sample to read
QA_DB=/tmp/qa.db node tests/e2e/paywall.js  # paywall off/on: limits, Pay later, grant-pass restore, expiry
```

## Options (environment variables)

- `BASE_URL` — server to test (default `http://localhost:8765`).
- `ADMIN_TOKEN` — must match the server's (default `qa-admin`).
- `SKIP_3G=1` — `robustness.js` skips the throttled load measurement (about a minute).
- `SHOTS=/some/dir` — `layout.js` saves a screenshot per screen and viewport there.
- `SAMPLE=60`, `SAMPLE_OUT=/tmp/sample.txt` — `content_check.js` sample size and output file.
- `QA_DB` — the server's database file, for `paywall.js` (it runs `server/app.py grant-pass` against it; default `/tmp/qa.db`).
- `SHOTS=docs/screenshots/paywall` — `paywall.js` also saves its screenshots there.

Errors from `www.desmos.com` and other blocked third-party hosts are ignored (see `IGNORE` in
`lib.js`). The scripts block the service worker so each run sees the current files.
