# Before launch: to-do list

The app is live for free at https://sat.constantinodev.com (Cloudflare Worker `daybreak`, static files only). Accounts, sync and reports are at https://sat-api.constantinodev.com, answered for now by the `daybreak-api` Worker and its D1 database. This is what has to happen before Conti's Review takes money or is promoted to students. Tick items off here as they land.

Sources: `docs/HOW_TO_SELL.md` (sections 2, 3 and 7), `docs/QA_REPORT.md` ("Still open"), `deploy/README.md`.

## 1. Paywall and the pass system (blocker)

The paywall is built and switched off. `APP_CONFIG.paywall` in `www/config.js` is the one switch; while it's `false` the live site behaves exactly as before. The limits are checked in the browser only, which a determined student can get around; that's accepted at this price. What's left is the payment provider and the launch-day switches.

**Decided**
- [x] Free/paid split: free = 25 practice questions a day (timed sections count), 1 full adaptive test, drills for the 3 weakest skills; the countdown plan, explanations, cheatsheets, sync and offline are free. Pass = unlimited everything. `freeLimits` in `www/config.js`; `PLAN_ROWS` in `www/js/account.js` reads it.
- [x] Price: $2 per test date, no founding price, 7-day refund (`HOW_TO_SELL.md` §2). Config: `passPrice`, `launchPrice`, `launchUntil` (left `null` until launch, so the app says "Price to be announced").
- [x] "Pay later" for the first 2 hours of practice (`trial.minutes`), with copy that asks a little more each time; after that the free limits are real.
- [x] How strict: checked in the app only. No server-side question split for now.
- [x] The student buys the pass from their own account. No "ask a parent to pay" flow.

**Design (Sunrise, light and dark).** Screenshots are in `docs/screenshots/paywall/`.
- [x] Paywall sheet at each limit: after the 25th question of the day (between questions, never mid-question), starting a second full test, opening a skill beyond the top 3. Says what was reached and when it resets, what the pass adds, the price, "valid until the end of <test date>", the buy button or "Payments open soon", and Pay later / Back to Home. Escape and the back button close it.
- [x] Soft indicators: "18 of 25 free questions today" on Home and the practice setup screens; skills 4+ as locked rows on the weak-topic card with "Unlock with the pass".
- [x] Pass status on Home and Account: "Test-Date Pass · active until <date> · N days left", what happens after the test day, and a gentle line when a pass has ended.
- [x] "What you get" and `www/landing.html` reworked around the real offer and price; the early-access wording stays until `paywall` is true.
- [x] Restore: logging in on a new device brings the pass back; the app also refreshes entitlements on open and on the Account page, without a reload.
- [ ] Receipt page (the payment provider's receipt may be enough). The refund policy is `www/refunds.html`; link it from the checkout.

**Build**
- [x] One check used by every limit: `Paywall.hasPass()` / `Paywall.check()` in `www/js/paywall.js`; the pass ends after the test day (local date).
- [x] Entitlements shape `{plan, earlyAccess, pass: null | {until, kind: 'test-date', orderId}}` shared by `server/app.py` and `workers/`, documented in `server/API.md`, with `grant-pass` / `revoke-pass` / `early-access` admin commands and unit tests on both backends.
- [x] e2e: `tests/e2e/paywall.js` (limits, Pay later and its copy, the 2-hour cutoff, midnight reset, full test and skill limits, checkout link, grant-pass restore, expiry, early access).
- [ ] Merchant of record: Paddle (or Stripe Managed Payments if the business's country is supported). Not Lemon Squeezy: it closed to new sellers on 16 Nov 2026 and stops processing on 31 Mar 2027.
- [ ] Set `checkoutUrl` to the hosted checkout; check the provider's passthrough format (the app adds `email` and `test_date` as query parameters; Paddle and Stripe may want them as custom data instead).
- [ ] Webhook on the server (`server/app.py` and `workers/`) that verifies the signature and calls `with_pass` / `withPass` on purchase and `without_pass` / `withoutPass` on refund or chargeback; tests on both backends.
- [ ] Free date change once; refuse passes more than 9 months out (server side, in the webhook).
- [ ] Analytics events for paywall shown, Pay later used, grace finished, checkout started, purchase, refund; watch the Pay later → purchase rate and refunds (`HOW_TO_SELL.md` §2).

**Launch day**
- [ ] In `www/config.js`: `paywall: true`, `passPrice: '$2'`, `checkoutUrl`. Bump `CACHE` in `www/sw.js`.
- [ ] Turn off `earlyAccess` for new accounts (`DEFAULT_ENTITLEMENTS` in `server/app.py` and `workers/src/api.js`); decide what existing early-access accounts keep (suggested: a free pass for their next test date via `grant-pass`).

## 2. Accounts API
Checked in Cloudflare on 23 Dec 2026: the route `sat-api.constantinodev.com/api/*` goes to the `daybreak-api` Worker, not to the Mac.
- [x] API on its own address, and `apiBase` in `www/config.js` pointing at it.
- [ ] Move it to the Mac when you're ready: "Switch from Cloudflare to the Mac" in `deploy/README.md`. `apiBase` stays the same. Follow the order there, because a sync that lands in D1 after the export gets deleted from the student's device.
- [ ] With the switch: turn on the backups (local, and off-Mac to R2), and check that the Mac stays up (sleep settings, restart on boot).

## 3. Accounts and trust
- [x] Password reset by email, on both backends. It stays off, and the app tells students to send a report, until:
- [ ] Turn the emails on: create the D1 table, verify a domain in Resend, add the key (`workers/README.md`, "Password-reset emails").
- [x] 13+ check at sign-up: birth month and year, checked in the app and on the server, never stored.
- [x] Privacy policy, terms and refund policy pages, linked from the app and landing page.
- [ ] Set `operator`, `operatorCountry` and `supportEmail` in `www/config.js`. Until then the legal pages say "an independent developer" and send people to the in-app report form.
- [ ] Have a lawyer look at the three pages before charging. They were written from what the code does, not by a lawyer.
- [ ] Simple, consent-based analytics on your own server (activation, day-7 return, free to paid, refunds); no third-party trackers.

## 4. Smaller fixes from QA (`docs/QA_REPORT.md`)
- [x] "Answered" totals no longer drop once history passes 50 sessions.
- [x] Final review screen: the timer keeps showing, and the section is submitted when it reaches zero.
- [x] Repeating decimals follow the SAT's rule: −0.666 and −0.667 count for −2/3, −0.66 doesn't.
- [x] One-file backup and restore of progress (Settings > Backup).
- [x] Fractions in answer choices are full size; at 360 px the test Report flag stays on its line.
- [x] Paywall copy: the setup screens mention Pay later while it's offered, and the landing page's free-test count follows `freeLimits`.
- [ ] Saved full tests: once 50 newer sessions push a full test out of History, its mistake review is deleted and it stops counting toward the free full test.
