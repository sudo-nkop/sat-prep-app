# Daybreak UI drafts

Four directions for the same five phone screens (Home, a Reading and Writing question, the answer explanation, full-test results, What you get) plus a laptop Math question, a worst-case screen, and Home and Question in the other colour mode.

Open `index.html` to flip between them (keys 1 to 4, arrows, R to replay). Each draft also opens on its own and has a light/dark button in its header; `?theme=light` or `?theme=dark` picks one.

| File | What it is |
|---|---|
| `a-sunrise.html`, `a.png` | A. Sunrise |
| `b-exam-calm.html`, `b.png` | B. Exam Calm |
| `c-focus-mono.html`, `c.png` | C. Focus Mono |
| `d-momentum.html`, `d.png` | D. Momentum |
| `tokens-a.css` to `tokens-d.css` | Each draft's tokens. The first group keeps the names in `www/styles.css`; the rest are new. |
| `compare.png` | Home and Question from all four, side by side |
| `index.html` | Picker harness (the `prototype` guide's picker, copied as written) |

Content is real: the kintsugi Transitions question (`c-transitions-007`), the "no solution" systems question (`c-linear-systems-010`), the long Harlow passage (`c-text-structure-purpose-010`), the route rule from `fulltest.js` (60% on Module 1 sends you to the harder Module 2), the 10-question drills and 5-answer minimum from `insights.js`, and the 56-day plan from `plan.js`. There is no price in the app yet, so every draft shows $19 marked "Example price".

Fonts: the stacks ask for system faces first (Avenir Next, Iowan Old Style, SF Pro, SF Pro Rounded). The render box has none of those, so the PNGs show Inter and Bitstream Charter in their place. C is the exception: its serif is KaTeX_Main, which the app already ships, so the render is what a phone would show.

## A. Sunrise

Warm and a little literary. Deep indigo night, a coral accent, and one amber sun that sits on the horizon of the Home card and rises as the plan goes on (day 33 of 56 puts it about 60% up). Headings are serif, everything you tap is sans. It suits a student who wants the app to feel like a calm ritual rather than a test, and it gives the paid product a face you could put on an icon or a landing page. The cost is that it has the most decoration of the four: the dawn gradient appears on two screens only, and if it spreads further it will start to look like a wellness app. Coral on white passes AA (5.5:1) but leaves little room to go lighter.

**Guides that shaped it.** `high-end-visual-design` (double-bezel Home card, button with a nested arrow knob, one soft gradient), `design-taste-frontend` and `frontend-design` (serif plus sans pairing, no centred hero, no uppercase kickers), `ui-ux-pro-max` (its "warm sunrise" lookup returned dark indigo with an orange accent, which matched the plan), `brandkit` (mark: a D whose bowl is a sun on a horizon line), `dataviz` (score shown as a bullet on the 400 to 1600 scale with last test marked; meter track is a lighter step of the fill), `interface-design` (results grouped as estimate, sections, then where the points went).

**Taste pass.** design-taste-frontend kept the stat tiles to two (streak, accuracy this week) and gave the 6-column mode grid one wide tile for the full test. dataviz set the hero number in sans at 52px, used a bullet on the 400 to 1600 scale instead of a gauge, and moved the band to a validated amber (`--data-band`; the pale gold it replaced failed the validator's lightness check). no-slop, humanizer and human-writing-style kept the copy plain ("Practice free. Add the pass for the run-up to test day."), wrote score ranges with hyphens instead of dashes, and kept every verdict to what happened ("Incorrect. You picked D.").

**Motion.** "Rise." Built in the draft: the sun climbs to its spot on load (1200ms, `cubic-bezier(0.32, 0.72, 0, 1)`), the score band grows from its left edge once (900ms), answer select is a 120ms colour change with a slight press, buttons press to 0.97. Described for the build: correct and incorrect reveal with colour only, no movement; screens slide 24px and fade in under 250ms. Animations sit behind `prefers-reduced-motion: no-preference`.

## B. Exam Calm

Light, neutral and close to the real test without copying it: a black question-number box, "Mark for Review" with a bookmark, a numbered navigator, a centred timer you can hide, outlined answer bubbles. One ink-teal accent, 8px corners, borders instead of shadows. It suits the student who is anxious about test day and wants practice to feel like the real thing, and it is the cheapest to build because it is closest to what `www/` already does. The trade-off is personality: on Home and Pricing it looks like a well-made utility, and nothing about it says "Daybreak" except the mark.

**Guides that shaped it.** `minimalist-ui` (flat surfaces, hairline borders, one accent, no gradients), `interface-design` (test-style tables for section scores and pricing, a strict two-level hierarchy), `web-design-guidelines` (table semantics, visible focus, 44px rows), `brandkit` (mark: a filled answer bubble sitting on a horizon line), `ui-research` (Digital SAT conventions: 27 R&W and 22 Math questions per module, 2 h 14 min, hideable timer, calculator and reference sheet).

**Taste pass.** design-taste-frontend made the Home modes a plain list with one-line subs and a 4-tab bar instead of tiles. dataviz put the score on an axis with ticks at 400, 800 and 1600 and moved the chart marks to a validated teal (`--data`; the button teal read as grey to the validator). no-slop and human-writing-style rewrote pricing from feature hype to "No subscription and no renewal. If you book a later test date, buy a new pass then." break-ui produced the worst case: a new user with no test date and no data, with "When is your SAT?" and "No weak skills yet" states.

**Motion.** Almost none, on purpose. Choices, marking and navigation change in 100ms or less, close to instant, as they do on test day. Built: a 0.98 press on buttons. Described for the build: a 150ms fade when the explanation opens, and nothing else.

## C. Focus Mono

Dark first and almost colourless. A huge light "23" on Home, passages set in Computer Modern (KaTeX_Main, so prose and maths share one face), square corners, hairline rules and 1px-gap grids. A single highlighter yellow marks whatever you are working on: the blank, your answer, the next button, the score band. It suits the strong, self-directed student who studies at night and finds bright, friendly apps patronising. The trade-off is warmth: an anxious first-timer may find it severe, and the yellow cannot carry text on a light background (1.3:1), so light mode needs an ink edge on every yellow mark.

**Guides that shaped it.** `industrial-brutalist-ui`, tempered (square corners, hairline grids, oversized numerals, no ornament; the raw textures and all-caps labels were left out), `design-taste-frontend-v2-experimental` and `gpt-taste` (editorial scale contrast between 152px numerals and 13px labels), `ui-ux-pro-max` ("dark monochrome editorial" lookup, one accent), `typeset` (serif for reading, sans for controls, light weight only for numerals), `brandkit` (mark: a solid square cut by a yellow slot at the horizon).

**Taste pass.** design-taste-frontend kept the mode grid to words and arrows, with no icons, and let one number (the days left) carry Home. dataviz kept the score as a band on a plain line with "last 1110" labelled directly, because the yellow fails the validator's lightness band in dark mode; the direct labels are the relief it asks for. humanizer changed the verdict from the soft "Not this time." to "Incorrect.", because a status word should say what happened. break-ui produced the worst case: three long skill names, one of them "Nonlinear equations in one variable and systems of equations in two variables", wrapping to three lines with counts that never truncate.

**Motion.** Built: the yellow highlight sweeps across the answer text from the left when you pick it (140ms), the score band draws in once (320ms), buttons press to 0.98. Described for the build: 180ms crossfades between screens. No springs, no overshoot.

## D. Momentum

Energetic and visibly about progress. Cobalt and pink colour blocks, chunky rounded controls, a ring for today's set (9 of 24), a week of streak dots, a gauge for the score. Heavy rounded type, no mascots or confetti. It suits the student who needs a push to open the app every day and responds to streaks. The trade-off is noise: Home has six blocks competing, it is the hardest to keep consistent as features are added, and the gamified look could undercut trust in the score estimate if the gauge is not clearly labelled as an estimate (it is, under the number).

**Guides that shaped it.** `gpt-taste` and `design-taste-frontend` (bento mode grid with one dark tile, bold blocks used for two things only), `make-interfaces-feel-better` (press scale 0.96 on tiles, concentric radii: 26px cards, 20px choices, 13px letter badges), `mobile-native` (Next on the thumb line, 56px choices, the timer as a pill you can tap to hide), `brandkit` (mark: a cobalt arc rising from the horizon with a pink sun at its tip), `interface-design` (results: gauge, section blocks with their Module 2 route, then weak skills).

**Taste pass.** design-taste-frontend held the colour blocks to two per screen. dataviz added a separate darker pink for chart marks (`--data-pop`), because the block pink was 2.7:1 on white, and turned the last-test marker into a radial tick you can actually see. human-writing-style changed "practising" to the US spelling and kept the streak copy factual ("6 day streak", "72% correct this week, up 5 points") rather than cheering. break-ui produced the worst case: a 1560-1600 score with both sections at 780-800 and no weak skills, which the gauge and copy handle ("The range stops at 1600, the top of the scale").

**Motion.** All built in the draft. Rings fill once on load (800ms ease-out). The incorrect badge pops in with a small overshoot (420ms, `cubic-bezier(0.34, 1.4, 0.64, 1)`); the overshoot is kept for verdicts and streak milestones, not every tap. Choices press to 0.97. Reduced motion turns all of it off.

## Impeccable critique

⚠️ DEGRADED: single-context (delegated read-only run: no sub-agent tool in this session, so the design review and the detector ran in one context, review first).

The detector (`impeccable detect --json`) ran on all four files and returned 31 findings. Most were false positives from static markup: "nested cards" fires because the phone frame itself counts as a card, and "cramped padding" fires on table rows that are vertically centred with `min-height`. The rest were real and are fixed below. No browser overlay was injected; the PNG renders stood in for visual inspection. No snapshot was saved.

| Draft | Heuristics (of 40) | Fixed after the critique |
|---|---|---|
| A Sunrise | 29 | "Start today's set" rendered inside the sun (a class-name clash); "Next question" fell off the explanation screen, now docked; detector caught a decorative gradient stripe on the pass card, removed and the price set in amber instead; the score band failed the dataviz check and was recoloured |
| B Exam Calm | 30 | tab bar sat under the home indicator; score ranges wrapped ("600-" / "640"); detector caught a dashed rule copied from the real test, now a hairline; mode list leading raised from 1.25 to 1.3; chart teal recoloured |
| C Focus Mono | 26 | yellow marks were 1.3:1 on the light background, now carry an ink edge (`--accent-edge`); the score broke over two lines; heading levels skipped from h1 to h3; the progress strip was display-only, now "7 of 27" opens the question grid; verdict copy said "Not this time." instead of the result |
| D Momentum | 27 | a class clash set "4 of 6 missed" in the maths serif; white on the cobalt tool buttons was 4.4:1, now darker; the last-test tick was invisible; pink bars were 2.7:1; results lacked the Module 1 percentages behind each route |

Lowest scores across all four: Help and Documentation (no help on what "estimated range" means beyond one sentence) and Error Prevention (nothing stops you leaving a module mid-way except the X). Both need product decisions more than visual ones.

Contrast was checked with a script over every token pair in both modes: body text, muted text, good and bad all pass AA on their surfaces in all four drafts. Tap targets are 44px or more everywhere.

## Research note

The `ui-research` guide asks for a look at how good products solve each screen. This session could not open Bluebook, Khan Academy, Duolingo or the other usual references, so I couldn't check them directly. The test conventions above come from the College Board's published Digital SAT format, not from screenshots.

## Recommendation

Go with **A. Sunrise**, and borrow B's question screen conventions (the numbered navigator and the "Mark for Review" bookmark) where A's dot navigator is weaker. The product is called Daybreak and is paid; A is the only draft where the name, the mark, the countdown and the plan are one idea (the sun rises as test day gets closer), and that is what will make someone pay for a pass rather than use a free question bank. Its question screen is already quiet, so test-day realism costs little. B is the safe fallback if the team would rather spend design effort on content than on brand.
