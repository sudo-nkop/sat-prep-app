# v2 architecture (for contributors and agents)

No build step. `www/index.html` loads, in order: `config.js`, `app.js` (core), then the feature
modules `js/insights.js`, `js/fulltest.js`, `js/plan.js`, `js/account.js`. All are classic scripts,
so the modules can use `app.js` globals directly (`allQuestions`, `questionById`, `currentSession`,
`fullSatState`, `go()`, `back()`, `load()`, `save()`, `KEY`, `shuffle()`, `shuffleChoices()`,
`isCorrectAnswer()`, `renderQuiz()`, `startTimer()`, `renderMath()`, `escapeHtml()`, `renderRichText()`,
`explanationHtml()`, `skillName()`, `domainName()`, `sectionName()`, `getQuestionLog()`, `getHistory()`,
`getSeenIds()`, `getMasteredIds()`, `addSeenIds()`, `refreshHome()`, `startQuestionSet(questions, {label, source})` to launch a practice set).

## Ownership (one module per feature; keep edits to app.js/index.html minimal)

| Feature | JS | CSS | Owns these DOM nodes in index.html |
|---|---|---|---|
| Weak topics (issue 1) | `js/insights.js` | `css/insights.css` | `#home-insights-card`, `#results-insights`, `#screen-insights` |
| Full test v2 (issue 2) | `js/fulltest.js` | `css/fulltest.css` | `#results-estimate`, `#results-review-tools`, `#screen-test-review`, module-break screen |
| Countdown plan (issue 3) | `js/plan.js` | `css/plan.css` | `#home-plan-card`, `#screen-onboarding`, `#screen-plan` |
| Product/account/report (issue 5) | `js/account.js` | `css/product.css` | `#screen-account`, `#screen-about`, `#report-overlay`, home tiles, settings, branding |

Register a screen with `registerScreen('insights', 'Title')` and fill its `<section>` from JS.

## Hooks (`on(event, fn)` in app.js)

| Event | Payload |
|---|---|
| `questions:loaded` | none: `allQuestions`, `questionById`, `skillTaxonomy` are ready |
| `screen:shown` | screen id |
| `home:refresh` | none |
| `session:finished` | `{ session, record, rows }`: `rows` are the question-log rows just written |
| `results:shown` | `{ session }` |
| `question:rendered` | `{ session, question }` |

## Data

* Question schema: `content/CONTENT_SPEC.md`. Skills: `www/data/skills.json` (`skillTaxonomy` in JS).
  Questions have `passage` (optional), `prompt`, `choices`, `answer`, `explanation`, `rationales`
  (keyed by original letter; `explanationHtml(q)` renders them with displayed letters), `tier` (`core`|`bank`).
* Question log (`KEY.questionLog`): array of `{ sid, t, mode, id, section, topic, difficulty, given, result, sec, total }`,
  where `result` is `'Correct'|'Incorrect'|'Skipped'`, `given` is the original (pre-shuffle) letter or the typed answer,
  and `sec` is seconds spent on the question.
* History (`KEY.history`): `{ when, mode, kind, score, total, durationMs, ... }`.
* New localStorage keys must start with `sat-app:` and be added to `KEY` (account sync relies on this prefix).

## Server

`server/` is a dependency-free Python 3 server: static `www/` + `/api` (accounts, progress sync, error
reports). `config.js` sets `apiBase`. See `server/README.md` and `deploy/`.
