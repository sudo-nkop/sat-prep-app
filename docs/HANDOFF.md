# Daybreak: handoff

State on 23 December 2026. `main` is at `faa4188` (PR #120). Whoever picks this up next, person or agent: read this first, then `CLAUDE.md`.

## What Daybreak is

A Digital SAT prep PWA built in vanilla HTML, CSS and JS, with no build step. "Daybreak" is the product name; the repository is `sudo-nkop/sat-prep-app`.

- **Question bank:** 6,678 original questions across 8 domains and 33 skills. It's built from `content/` into `www/data/questions.json` (v2.0.0). Every wrong answer has a rationale, and every Reading & Writing question shows its full passage.
- **Practice:** practice by section, timed sections, Endless, and cheatsheets.
- **Adaptive full test:** two modules per section. Module 2 gets harder or easier based on Module 1. Results give an estimated score range, clearly labelled as an estimate, plus a mistake review with filters and "Retry my mistakes".
- **Weak topics:** reports by skill ("you miss 60% of transitions questions") with 10-question drills.
- **Countdown plan:** asks for the test date at first open, then gives a daily set until that day.
- **Accounts:** sync progress to the server, in-app error reports, and a "What you get" page.
- **Look:** the "Sunrise" design, with light, dark and "match device" themes.
- **Paywall:** built and switched off (see below).

## Where it runs

- **App:** https://sat.constantinodev.com. A Cloudflare Worker (`workers/wrangler.toml`) serves `www/` only. Cloudflare Workers Builds deploys on every push to `main` once it's connected to the repo. Until then, nothing deploys automatically. GitHub Pages is retired.
- **API and user data:** `server/app.py` (Python standard library) with SQLite on the owner's Mac, reached at https://sat-api.constantinodev.com through a Cloudflare Tunnel. `www/config.js` sets `apiBase` to that address.
  - Install, switching, backups (local and off-Mac to R2) and restore are all covered in `deploy/README.md`.
  - The Tailscale Funnel fallback is there too.
- **Fallback API:** `workers/wrangler.api.toml`, a Workers + D1 version that is not deployed. Don't add an API or D1 binding to the production Worker.
- **Check this:** the comment at the top of `workers/wrangler.toml` still says accounts are "the separate daybreak-api Worker for now". `CLAUDE.md` and `deploy/README.md` say the Mac serves the API. Confirm which is true and fix the comment.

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
- **Service worker cache:** bump `CACHE` in `www/sw.js` (now `sat-app-v38`) when shipping `app.js`, `styles.css` or `questions.json`.
  - The service worker serves its cached copy first and updates in the background.
  - The app reloads itself into a new version on Home, or the next time the student returns to Home.
- **Payments:** no fake checkout and no card fields.
- **Merging:** merging to `main` deploys once Workers Builds is connected. Merge only on purpose.

## Docs map

| File | What's in it |
|---|---|
| `docs/LAUNCH_TODO.md` | What's left before charging. Its intro and §2 still describe GitHub Pages and an API that wasn't running; both are out of date now that the domain, Worker and tunnel exist. |
| `docs/HOW_TO_SELL.md` | Positioning, pricing, launch calendar, copy and risks. |
| `docs/V2_ARCHITECTURE.md` | Modules, the hook bus and the data layout. |
| `docs/QA_REPORT.md` | The QA pass, its 18 fixes, and the items still open. |
| `server/API.md` | API endpoints and the entitlements shape. |
| `deploy/README.md` | The Mac, the tunnel, backups and R2. |
| `content/CONTENT_SPEC.md` | The question format and the quality bar. |
| `docs/screenshots/` | Current screens. Paywall screens are in `paywall/`; design drafts are in `design/ui-drafts/`. |

## Open items, most important first

1. Set up the payment provider, the checkout link and the webhook, then flip the launch-day switches (`LAUNCH_TODO.md` §1).
2. Add password reset by email, a 13+ check at sign-up, and privacy, terms and refund pages (§3).
3. Connect Cloudflare Workers Builds, if it isn't connected yet.
4. Update the out-of-date parts of `LAUNCH_TODO.md` and the `wrangler.toml` comment.
5. Smaller QA leftovers (§4):
   - "Answered" totals drop once history passes 50 sessions.
   - The timer display on the final review screen.
   - Whether to accept repeating decimals.
   - A backup file for progress.
   - Small fractions in answer choices.
   - Two copy fixes on the paywall: the setup screens say "today's 25 are done" while Pay later is still offered, and the landing page's "one full practice test" is fixed text.

## Automation in the original session

Two scheduled tasks fire into the original Claude Code session. They never deploy, never merge into `main`, and never touch Cloudflare.

- **Night shift**, 02:17–05:17 Uruguay time: research, and growing the hard questions to about 7,200.
- **Catch-up**, every 2 hours: checkpoints work, keeps branch `claude/vigilant-goodall-vlew9r` level with `main`, and runs the checks.

To stop them, ask that session, or delete them from the scheduled tasks list in Claude.
