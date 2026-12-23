# Before launch: to-do list

The app is live on GitHub Pages for free. This is what has to happen before Daybreak takes money or is promoted to students. Tick items off here as they land.

Sources: `docs/HOW_TO_SELL.md` (sections 2, 3 and 7), `docs/QA_REPORT.md` ("Still open"), `deploy/README.md`.

## 1. Redesign the paywall and the pass system (blocker)

Today there is no paywall: every feature is free, the "What you get" page only describes a planned split, and the `entitlements` field on accounts (`{plan: 'free', earlyAccess: true, pass: null}`) is never checked. The whole bank is a public file, so any check done only in the browser can be bypassed.

**Decide first**
- [ ] Final free/paid split. The guide recommends making the countdown plan free (it brings students back daily and sets up the offer); `PLAN_ROWS` in `www/js/account.js` still marks it paid-only.
- [ ] Price and offers: $19 per test date, $12 founding price until the 6 March 2027 SAT, $9 retake add-on, 7-day refund (see `HOW_TO_SELL.md` §2).
- [ ] How strict: limits checked only in the app (simple, bypassable with developer tools), or paid questions served only by the server to pass holders (needs the API running; see below).

**Design (Sunrise style, light and dark)**
- [ ] Upgrade screen shown at each limit (26th question of the day, second full test, skills beyond the top 3), saying what was reached and what the pass adds, with "Not now".
- [ ] "Ask a parent to pay" flow: a shareable link that opens checkout for the student's account.
- [ ] Pass status on Home and Account: days left until the test date, what happens after it, retake add-on.
- [ ] Rework "What you get" and `www/landing.html` around the real offer, with the real price and no "early access" wording once payments start.
- [ ] Restore purchase / log in on a new device; receipt and refund pages.

**Build**
- [ ] Merchant of record: Paddle (or Stripe Managed Payments if the business's country is supported). Not Lemon Squeezy: it closed to new sellers on 16 Nov 2026 and stops processing on 31 Mar 2027.
- [ ] Checkout button that carries the account id; webhook on the server (`server/app.py` and `workers/`) that verifies the signature and writes `pass: {until: <test date>, kind, orderId}` into `entitlements`; refunds and chargebacks clear it.
- [ ] One `hasPass()` check used by every limit in the app; pass expires after the test day; free date change once; pass can't run past 9 months.
- [ ] If going strict: split the bank into a public free set and a paid set the server returns only with a valid pass; keep offline use working for pass holders.
- [ ] Turn off `earlyAccess` for new accounts on launch day; decide what existing early-access accounts keep.
- [ ] Tests: server unit tests for the webhook and entitlement rules (both servers), and an e2e script in `tests/e2e/` for free limits, upgrade, pass expiry and restore.

## 2. Run the API so accounts, sync and reports work on the live site
- [ ] Start the server on the Mac (`deploy/README.md`). No domain needed: Tailscale Funnel gives a free `https://<mac>.<tailnet>.ts.net` address. Alternatively deploy `workers/` to a free `*.workers.dev` address.
- [ ] Set `apiBase` in `www/config.js` to that address and add the Pages origin to the server's allowed origins; merge to redeploy.
- [ ] Backups of the database, and a check that the Mac stays up (sleep settings, restart on boot).

## 3. Accounts and trust
- [ ] Password reset by email (today the app tells users to send a report).
- [ ] 13+ check at sign-up.
- [ ] Privacy policy, terms and refund policy pages, linked from the app and landing page.
- [ ] Simple, consent-based analytics on your own server (activation, day-7 return, free to paid, refunds); no third-party trackers.

## 4. Smaller fixes from QA (`docs/QA_REPORT.md`)
- [ ] "Answered" totals drop once history passes 50 sessions.
- [ ] Final review screen: the timer display stops until you return to the test (the limit is still enforced).
- [ ] Decide whether to accept repeating decimals like −0.666 for −2/3.
- [ ] One-file backup and restore of progress.
- [ ] Fractions in answer choices render small; at 360 px the test Report flag wraps.

## 5. Optional
- [ ] Domain (about $10–11/yr) for a nicer address and `api.<domain>`; not required to launch.
