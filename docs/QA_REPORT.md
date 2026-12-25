# Conti's Review pre-launch QA report

Branch `claude/vigilant-goodall-vlew9r`, tested December 2026 in headless Chromium (Playwright)
against the real stdlib server (`server/app.py`) with the real 6,678-question bank. Every area
below has a script in `tests/e2e/` (see its README) that can be rerun.

## Results by area

Final run, after all fixes:

| # | Area | Script | Result |
|---|------|--------|--------|
| 1 | Onboarding (booked, unbooked, skip, log-in link, today / past / >548 days, reload mid-way) | `onboarding_home.js` | Pass (after fixes) |
| 2 | Home (countdown + sun, weakest-skill card before/after 20 answers, tiles, back nav, browser back) | `onboarding_home.js` | Pass (after fixes) |
| 3 | Practice (MC, free response 3/4, decimals, negatives, accept lists, skip, shuffled rationales, report, search, cheatsheets) | `practice.js` | Pass (after fixes) |
| 4 | Daily plan (start/finish, persists, day rollover, test day passed, change date) | `onboarding_home.js` | Pass (after fixes) |
| 5 | Weak topics ("You miss X%" vs the log, "Practice these 10", priority order) | `practice.js` | Pass (after fix) |
| 6 | Full test (4 modules, routing both ways, timer expiry, navigator, Mark for Review, leave + resume, estimate label, review filters, Retry my mistakes, saved tests) | `fulltest.js` | Pass |
| 7 | Timed sections and Endless | `practice.js` | Pass (after fix) |
| 8 | Accounts (sign up, log in, wrong password, sync A→B, offline→online, delete, report → admin) | `accounts.js` | Pass (after fix) |
| 9 | Settings (light / dark / device theme, accent contrast, import/export, reset) | `settings_history.js` | Pass (after fixes) |
| 10 | History (list, CSV, delete session) | `settings_history.js` | Pass (after fix) |
| 11 | Layout at 360×740, 390×844, 768×1024, 1280×800 (scroll, overlap, ≥44 px targets, focus, keyboard-only, reduced motion) | `layout.js` | Pass |
| 12 | Robustness (storage full / blocked / corrupt, 20,000 log rows, Fast 3G) | `robustness.js` | Pass (after fixes) |
| 13 | Content: render scan of all 6,678 questions + 60 read by hand | `content_check.js` | Pass (after fix) |
| – | Sandboxed preview (no modals, no service worker, no API, both iframe sandbox variants) | `sandbox.js` | Pass (after fixes) |

Script totals on the final run: onboarding_home 74/74, practice 68/68, fulltest 50/50,
accounts 25/25, settings_history 28/28, layout 17/17, robustness 16/16 (14/14 with
`SKIP_3G=1`), sandbox 26/26, content_check 9/9.

Repo checks: `python3 scripts/check_questions.py` → 6678 questions, 0 problems.
`python3 -m unittest discover -s server` → 36 tests OK. `cd workers && npm test` → 33 vitest tests
pass and the Python/Worker password-hash cross-check passes.

## Bugs found and fixed

Severity: **blocker** = can't launch with it, **major** = a paying student would hit it and lose
work or trust, **minor** = wrong or rough but has a workaround.

| Severity | Bug | Fix |
|---|---|---|
| Major | Android back and browser back left the app from any screen, mid-test included. | `1e828d5` back now walks the in-app screens; mid-quiz it asks first, and it closes open dialogs and panels |
| Major | Back from Results reopened the finished quiz, and Finish could save the session twice. | `1e828d5` |
| Minor | Onboarding and the plan editor accepted typed dates more than 548 days out; year 9999 froze the summary step for about 11 s. | `1e828d5` |
| Minor | Landing page and About said "About 5,000 questions" (bank has 6,678). Plan blurb said "days per week" but the form asks for minutes per day. | `915a766` → "6,600+ original questions" |
| Major (preview) | Native `alert`/`confirm` silently did nothing in the sandboxed preview, so delete session, reset, clear history, log out, delete account, and discard or restart a full test all failed there. | `779f9fc` in-app dialog and toast everywhere |
| Minor | Submitting with no answer gave no feedback in the preview; the message also mentioned a "Flag" button that doesn't exist. | `779f9fc` |
| Minor | Endless topic list showed raw slugs (`linear-equations-one-var`), and its change listeners piled up each visit. | `779f9fc` |
| Minor | The Desmos iframe loaded on every app start (slow, and errors when offline). Now it loads on first use. | `779f9fc` |
| Minor | Back from an open cheatsheet went Home instead of to the cheatsheet list. | `779f9fc` |
| Minor | Skill drills put a question you just missed behind others if you had once got it right. | `779f9fc` |
| Major | The Account screen re-rendered after the server health check or a sync and wiped the email/password being typed (and the delete-account password). | `78e6d97` |
| Minor | No "follow my device" theme. | `0147116` "Match device", follows changes live |
| Major | Storage full: `save()` threw inside finishing a session and submitting an answer, so results never appeared, the explanation didn't show, and the student got no message. Around 20,000 log rows (about 4 MB) already nears Chrome's limit. | `f37fa87` save never throws; it trims the oldest quarter of the question log and retries, else shows one toast |
| Major (preview) | If storage is blocked (opaque-origin sandbox, strict privacy settings) the app died before loading the questions. | `f37fa87` in-memory fallback for the visit |
| Major | A stored value of the wrong type (for example history = `123` after a bad import or an old version) crashed start-up with "hist.reduce is not a function". | `f37fa87` wrong-shape values count as missing |
| Minor | `navigator.serviceWorker` threw in an opaque-origin sandbox. | `6dba66d` |
| Minor | Three math questions said "The table shows…" but showed no table; the data was squeezed into the prompt as a sentence. | `f5c3e91` real tables (`c-two-variable-data-003`, `-006`, `c-probability-003`) |
| Major | The streak used UTC dates, so practice after about 7 pm in the US counted as the next day and broke streaks. Home also kept showing an old streak after missed days. | `966a783` local days, and a stale streak shows 0 |

`359833f` bumps the service worker cache to `sat-app-v35`. `3fa3b98` adds the test scripts.

The in-app dialog and toast work in the sandboxed preview. Things that still can't work there, by
design: there is no offline cache (no service worker), Account and sync show
their "server not reachable" state, reports are queued on the device (the student is told), and
Desmos is blocked if outside iframes are blocked (the built-in calculator panel just stays empty).

## Measurements

- **20,000 question-log rows (4.01 MB):** reload to Home 405–452 ms. Render times: refreshHome
  46–79 ms, insights 16–20 ms, plan 120–161 ms, history 4–6 ms, finishing a session 63–90 ms.
- **Fast 3G (CDP throttle) against `server/app.py`:** DOM ready 5.8 s, Home drawn 5.8 s, question
  bank ready **59.2 s**, 8.86 MB transferred. The Python server doesn't gzip, so the 8.9 MB
  `questions.json` goes out raw. Gzipped it is 2.24 MB, so behind GitHub Pages (which gzips) expect
  roughly 12–13 s on the same link. Until the bank arrives, Home shows but practice can't start.
- **Custom accent contrast:** the accent ink on cards was ≥ 4.5:1 for every colour tested. The worst
  button text was #808080 in light theme at 4.29:1 (passes for large text, not for normal text).

## Content spot check

- **Full scan (all 6,678):** no KaTeX errors, no unrendered `$…$`, no leftover `[[X]]`, no
  broken tables, no duplicate choices, every MC answer is one of its choices, every wrong choice
  has a rationale, every free-response key parses as a number. 3 questions referred to a table
  that wasn't shown: fixed (above). Shuffling: 400 MC questions checked, and the rationale and
  explanation letters follow the displayed order. The bank has no `[[A]]` citations today, so that
  mapping was checked in code only.
- **60 read by hand** (10 per section × difficulty): 60/60 have the right key, a sensible
  explanation and sensible wrong-answer reasons. I re-worked the maths ones, including the harder
  word problems (catch-up times, weighted means, the median bounds proof). R&W passages are shown
  in full, and tables and dollar amounts render correctly. No errors found.

## Not fixed (report only)

| Severity | Issue | Why it's left |
|---|---|---|
| ~~Major (if the Mac server hosts the app)~~ Fixed after QA | `server/app.py` now gzips text files over 1 KB (cached in memory until the file changes, `Vary: Accept-Encoding`, 304 revalidation kept). Re-measured: bank ready in **17.5 s** on Fast 3G (2.26 MB transferred), down from 59 s. Regression test `test_gzip_large_text`. | Done. |
| ~~Minor~~ Fixed after QA | History keeps only 50 sessions, but Home "answered in all" and the History scoreboard sum the history, so after 50 sessions the totals drop. | The totals add the logged answers of sessions that dropped off the list. |
| ~~Minor~~ Fixed after QA | On the pre-submit review screen the module timer display stops, and expiry doesn't auto-submit until the student goes back (the deadline is still enforced). | The clock keeps showing there, and the section is submitted at zero. |
| ~~Minor~~ Fixed after QA | Repeating-decimal answers depend on each question's accept list (for example −2/3 doesn't accept −0.666, while 10/3 accepts 3.33). | `isCorrectAnswer` applies the SAT's rule to fraction keys: cut or rounded, filling the 5-character box. |
| ~~Minor~~ Fixed after QA | No full backup/restore of progress as a file (CSV export of history only; Advanced import/export covers questions). | Settings > Backup (`js/backup.js`); restoring merges and never deletes. |
| ~~Minor~~ Fixed after QA | Fractions inside answer choices render small (inline `\frac`). | Drawn in display style. |
| ~~Minor~~ Fixed after QA | At 360 px the Report flag on a test question wraps onto its own line. | Tighter spacing on narrow phones. |
| Minor | Custom accent #808080 gives 4.29:1 button text. | Could clamp accent lightness; borderline. |
| Note | Existing users' streak may be off by one day once, at the switch from UTC to local dates. | One-time and harmless. |
