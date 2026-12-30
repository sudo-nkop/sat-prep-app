# Conti's Review: handoff

State on 25 December 2026, after merging `main` at `db19cbf` (PR #128). Whoever picks this up next, person or agent: read this first, then `CLAUDE.md`.

## What the app is

A Digital SAT prep PWA built in vanilla HTML, CSS and JS, with no build step. The product name is "Conti's Review", shared with the study suite it belongs to (chosen 25 Dec 2026; don't bring back "SAT Prep" or "Daybreak"). Internal identifiers such as the `daybreak` Worker keep the old name. The repository is `sudo-nkop/sat-prep-app`.

- **Question bank:** 6,953 original questions, at least one-third hard in every skill, across 8 domains and 33 skills. It's built from `content/` into `www/data/questions.json` (v2.0.0, about 9.2 MB). Every wrong answer has a rationale, and every Reading & Writing question shows its full passage.
- **Practice:** practice by section, timed sections, Endless, and cheatsheets.
- **Adaptive full test:** two modules per section. Module 2 gets harder or easier based on Module 1. Results give an estimated score range, clearly labelled as an estimate, plus a mistake review with filters and "Retry my mistakes".
- **Weak topics:** reports by skill ("you miss 60% of transitions questions") with 10-question drills.
- **Countdown plan:** asks for the test date at first open, then gives a daily set until that day.
- **Accounts:** sync progress to the server, in-app error reports, and a "What you get" page.
- **Look:** the "Sunrise" design, with light, dark and "match device" themes.
- **Paywall:** built and switched off (see below).

## Where it runs

- **App:** https://sat.constantinodev.com. A Cloudflare Worker (`workers/wrangler.toml`) serves `www/` only. Cloudflare Workers Builds deploys on every push to `main` once it's connected to the repo. Until then, nothing deploys automatically. GitHub Pages is retired.
- **API and user data, today:** https://sat-api.constantinodev.com/api/* goes to the separate `daybreak-api` Worker with D1 (`workers/wrangler.api.toml`), as checked in Cloudflare on 23 Dec 2026 (`docs/LAUNCH_TODO.md` §2). `www/config.js` sets `apiBase` to that address.
- **API, planned:** `server/app.py` (Python standard library) with SQLite on the owner's Mac behind a Cloudflare Tunnel, at the same address. Follow "Switch from Cloudflare to the Mac" in `deploy/README.md`; backups (local and off-Mac to R2), restore and the Tailscale Funnel fallback are there too.
- **Note:** `CLAUDE.md` describes the Mac setup as if it were already live. Don't add an API or D1 binding to the production `daybreak` Worker.

## Paywall (off)

The design is in `docs/HOW_TO_SELL.md` §2. The status and what's left are in `docs/LAUNCH_TODO.md` §1. The code is `www/js/paywall.js` and `www/css/paywall.css`.

- **Free:**
  - 25 practice questions a day. Timed sections count toward the 25.
  - 1 full adaptive test.
  - Drills for the 3 weakest skills.
  - The plan, explanations, cheatsheets, sync and offline use.
- **Test-Date Pass, $2:** unlimited everything until the end of the test day. One payment, no renewal, no founding price. There is no "ask a parent to pay" flow.
- **Pay later:** for the first 2 hours of practice (`trial.minutes`), the paywall also has a Pay later button. Its copy asks a little more each time; it's in one list at the top of `paywall.js`. After that, the limits are real.
- **Switches in `www/config.js`:**
  - `paywall: false` (the master switch)
  - `passPrice: null` (planned `'$2'`)
  - `checkoutUrl: null` (null shows "Payments open soon")
  - `freeLimits`
  - `trial`
- **Testing by hand:** `python3 server/app.py grant-pass <email> <YYYY-MM-DD>`, plus `revoke-pass` and `early-access <email> on|off`. The Workers version is `workers/scripts/grant-pass.mjs`.
- **Not built:**
  - The payment provider. Choose Stripe Managed Payments if the business's country is supported: about $0.43 per $2 sale, against Paddle's about $0.60. Not Lemon Squeezy, which stops processing on 31 March 2027.
  - The checkout passthrough format.
  - The webhook that writes `entitlements.pass`.
  - Analytics.
  - The launch-day switches.
- The limits are checked in the browser only. That's an accepted trade-off at this price.

## Checks to run

```bash
python3 scripts/build_bank.py && python3 scripts/check_questions.py   # 6,678 questions, 0 problems
python3 -m unittest discover -s server
cd workers && npm test
```

Browser tests are in `tests/e2e/`; see its README. Start the server and point the test at the same database file:

```bash
ADMIN_TOKEN=qa-admin RATE_LIMIT_SIGNUP=1000/3600 RATE_LIMIT_LOGIN=1000/300 RATE_LIMIT_REPORT=1000/3600 python3 server/app.py --port 8765 --db /tmp/qa.db
```

```bash
QA_DB=/tmp/qa.db node tests/e2e/paywall.js        # add SHOTS=docs/screenshots/paywall to refresh screenshots
```

Last results:

| Script | Checks passed |
|---|---|
| paywall | 95 |
| onboarding_home | 74 |
| practice | 68 |
| fulltest | 50 |
| sandbox | 26 |
| accounts | 25 |
| settings_history | 28 |
| layout | 17 |
| robustness | 14–16 (with `SKIP_3G=1`) |

## Rules that bite

- **Explanations:** cite answer choices as `[[A]]`…`[[D]]`, never as bare letters, because choices are shuffled at runtime.
- **Content:** edit questions in `content/`, never in `questions.json`.
- **Service worker cache:** bump `CACHE` in `www/sw.js` (now `sat-app-v48`) when shipping `app.js`, `styles.css` or `questions.json`.
  - The service worker serves its cached copy first and updates in the background.
  - The app reloads itself into a new version on Home, or the next time the student returns to Home.
- **Payments:** no fake checkout and no card fields.
- **Merging:** merging to `main` deploys once Workers Builds is connected. Merge only on purpose.

## Docs map

| File | What's in it |
|---|---|
| `docs/LAUNCH_TODO.md` | What's left before charging, kept up to date. |
| `docs/HOW_TO_SELL.md` | Positioning, pricing, launch calendar, copy and risks. |
| `docs/V2_ARCHITECTURE.md` | Modules, the hook bus and the data layout. |
| `docs/QA_REPORT.md` | The QA pass and its fixes. |
| `docs/RESEARCH.md` | What successful test-prep products do that this app doesn't yet, with ranked recommendations. |
| `server/API.md` | API endpoints and the entitlements shape. |
| `deploy/README.md` | The Mac, the tunnel, backups and R2. |
| `content/CONTENT_SPEC.md` | The question format and the quality bar. |
| `docs/screenshots/` | Current screens. Paywall screens are in `paywall/`; design drafts are in `design/ui-drafts/`. |

## Open items, most important first

1. Set up the payment provider, the checkout link and the webhook, then flip the launch-day switches (`LAUNCH_TODO.md` §1).
2. Ask Desmos whether the embedded calculator needs a licence before charging (`LAUNCH_TODO.md`, `docs/RESEARCH.md`).
3. Add password reset by email, a 13+ check at sign-up, and privacy, terms and refund pages (§3).
4. Move the API to the Mac when ready, or keep the Worker (§2), and connect Cloudflare Workers Builds if it isn't yet.
5. Saved full tests lose their mistake review once 50 newer sessions push them out of History (§4).
6. Content: several skills sit exactly at one-third hard, so an easy or medium question added there tips them below it. Two items worth a look: `nonlinear-equations-0210` (same template as 0121) and `rhetorical-synthesis-0286` (turns on emphasis).

## Automation in the original session

Two scheduled tasks fire into the original Claude Code session. They never deploy, never merge into `main`, and never touch Cloudflare.

- **Night shift**, 02:17–05:17 Uruguay time: research, and growing the hard questions to about 7,200.
- **Catch-up**, every 2 hours: checkpoints work, keeps branch `claude/vigilant-goodall-vlew9r` level with `main`, and runs the checks.

To stop them, ask that session, or delete them from the scheduled tasks list in Claude.
