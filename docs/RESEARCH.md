# What successful test-prep products do that Conti's Review doesn't (yet)

Research notes, written 24 December 2026. This builds on `docs/HOW_TO_SELL.md` and doesn't repeat its competitor price table, launch calendar or copy. The question: which features, pricing choices and question formats from products that actually worked are worth copying for a one-person, $2, vanilla-JS app?

**How this was researched.** Web searches on 24 December 2026. The research environment could not open most pages directly (blog.duolingo.com, research.duolingo.com and blog.khanacademy.org all failed to resolve), so most facts below come from search-engine summaries of the pages listed in the sources, not from reading each page in full. Treat any number here as "reported by that source", and re-check it before quoting it publicly. Lines marked *inference* are my judgment, not something a source said.

**What Conti's Review already has** (checked in the code, so I don't recommend it twice): a daily streak and an in-app reminder banner (`app.js`), browser notifications that fire only while the app is open (`scheduleReminder()` uses a timer), a spaced "review" share inside the plan's daily set (`js/plan.js`), mastered-question tracking, Bluebook-style Mark for Review, answer eliminator, hide timer, reference sheet, an embedded Desmos panel, an adaptive full test with a labelled score range (`js/fulltest.js`), weak-skill drills, offline practice through the service worker, and free-response questions checked numerically.

---

## 1. Summary: what matters most, ranked

| # | Recommendation | Effort | Why |
|---|---|---|---|
| 1 | **Sort out Desmos before charging.** Ask Desmos whether the iframe embed is allowed in a paid product. Until they answer, have a plan B: open Desmos in a new tab | S | Desmos's API terms call any production use by end users "commercial" and require a paid plan, listed at $100/month and up [23]. Conti's Review embeds `desmos.com/calculator` and is about to charge. The calculator also doesn't work offline |
| 2 | **A real review queue for missed questions** ("4 reviews due" on Home) with growing intervals, cleared only by getting the question right twice on different days | M | Spaced review is the core of Anki, Brainscape and Pocket Prep's "Missed Questions" mode [8][9][10]. Conti's Review has the data but only mixes some review into plan sets |
| 3 | **Make free-response entry match the real test:** character limit, an answer preview, and Bluebook's rule for decimals that don't fit | S | About 25% of SAT math is student-produced response [21]. Today the input accepts anything numeric, which teaches habits the real test punishes. This also settles the open QA question about repeating decimals |
| 4 | **"Desmos way" solutions** in math explanations, plus a filter for questions where graphing is fastest | M (content) | One prep company counts about a third of math questions on the official practice tests as solvable with Desmos [22]. OnePrep's reviewers single out its Desmos explanations [24]. Conti's Review's explanations are algebra-only |
| 5 | **Streak freeze, plus one opt-in daily push for students who install the app** (never more than one a day, backs off when ignored, quiet at night) | S for the freeze, M for push | A 7-day streak goes with 2.4× next-day return at Duolingo [1]. Duolingo's tuned notifications added only 0.5% DAU, but 2% new-user retention [4]. Today's reminders never reach a closed app |
| 6 | **Highlight and note on Reading & Writing passages, plus a line reader** | M | These are "universal tools" in Bluebook that every test taker gets [20]. Conti's Review copies the other Bluebook tools but not these |
| 7 | **Say how much the score range rests on.** Add "based on N questions" to the range, show a practice-based range between full tests, and point students to a Bluebook test when they look ready | S–M | Magoosh says its predictor barely moves after about 150 questions per section [17]. The DET practice test shows a range and calls it "not as accurate as the real test" [18] |
| 8 | **A public "fixed errors" log and one page per skill** | S–M | Magoosh got its first customers from daily, expert-written blog posts, reaching 20,000 visits a month in 5 months [30]. A visible fix log is the cheapest trust signal a one-person app has (*inference*) |

---

## 2. Findings by theme

### Retention and habit

What worked elsewhere:

- Streaks, softened. Duolingo reports that learners who reach a 7-day streak are 2.4 times more likely to come back the next day [1], and 3.6 times more likely to finish their course (January 2022) [2]. Both figures are correlations the company published itself. Learners can hold up to two Streak Freezes at once, which save the streak on a missed day [1]. Learners with a Friend Streak are 22% more likely to finish their daily lesson [3]. When Busuu added a streak, Sensor Tower saw total sessions rise 15% the next month [5].
- Notifications that learn to be quiet. Duolingo's KDD 2020 paper treats each reminder template as a bandit arm, with a "recovering" penalty so the same message isn't sent again soon. A reminder only counted as a success if a lesson followed within two hours [4]. The result was +0.5% total DAU and +2% new-user retention over a strong baseline [4]. That's a modest gain, at the scale of a company with a research team. For a teen audience the backdrop matters. Common Sense Media's 2023 study found a median of 237 notifications a day on the teens' phones it tracked [6]. One more ping competes with hundreds.
- Push on iPhone needs an installed app. Since iOS 16.4, web push works only for web apps added to the Home Screen, and permission can only be asked in response to a tap [7]. In a normal Safari tab it isn't available.
- Spaced repetition. Anki's FAQ says its newer FSRS scheduler needs fewer reviews than the old one for the same retention [8]. Brainscape asks the learner to rate confidence from 1 to 5 and uses that to schedule the card [9]. Pocket Prep, an exam-prep app for professional certifications, keeps "Missed Questions" and "Weakest Subject" modes for paying users [10].
- Interleaving. In a randomized trial with 787 seventh-graders, mixed (interleaved) math practice beat blocked practice on a test weeks later, 61% to 38% (d = 0.83) [16]. A later study by other researchers found no effect on cumulative end-of-year tests [16], so the gain may be short-lived. Conti's Review's mixed daily sets already lean this way.

**What it means for Conti's Review.** The streak and banner exist, but nothing protects the streak, and reminders can't reach a closed app. The review data exists too (the question log has every miss), but review only shows up as a share of plan sets. A missed question that never comes back is the biggest learning loss in the app right now (*inference*). Spaced review is a strong free feature because Pocket Prep charges for it [10].

### Explanations

What worked elsewhere:

- Explain the wrong answers. UWorld's SAT marketing leads with explanations of "each of the incorrect answers", not just the right one [12]. Students on medical forums compare UWorld's rationales favourably with official ones that amount to "B is wrong because C is right" [12]. A meta-analysis of 40 studies of computer-based feedback found elaborated feedback (an explanation) worked best, with an average effect of about 0.49, against about 0.05 for right/wrong only and 0.32 for showing the correct answer [11]. The effect was smaller in primary and high school [11].
- Video. Magoosh advertises a video explanation for every GRE question and "video or text" explanations for its 1,750+ SAT questions [13]. 7Sage grew on free video explanations of every LSAT Logic Games question until LSAC's lawyers asked for them to be taken down in 2019 [32].
- Hints before the answer, rationales after. Khan Academy separates the two. Hints help while answering; rationales come after submitting; reading every hint gives a full worked example [14].
- Calculator-first solutions. OnePrep's reviews on Trustpilot praise its Desmos-integrated explanations [24].

**What it means for Conti's Review.** Conti's Review's rationale for every wrong choice is already the right form, and the research supports it. Two gaps: math explanations show the algebra only, never the Desmos route that many students will actually use on test day, and there's no help between "stuck" and "show me the answer". Video for 6,678 questions isn't realistic for one person (see section 4).

### Score prediction and labelling

What worked elsewhere:

- **Magoosh** predicts a score from the number and difficulty of questions answered, calibrated against past students' real GRE scores. It says the prediction gets more accurate with more questions and barely moves after about 150 in a section [17]. Users report it both under- and overestimating [17].
- **Duolingo English Test** practice ends with an estimated score *range*. Duolingo narrowed the range after aligning practice scoring with the real test, and its guide says the range "is an estimate and not as accurate as the real test" [18].
- **UWorld** sells a set number of "self-assessments with score predictor" per plan [36].
- **College Board** calls a Bluebook practice score "highly indicative" when taken close to test day under real timing [19]. Third-party tutoring sites report real scores a median of about 20 points below Bluebook practice scores; that's their data, not College Board's [19].

**What it means for Conti's Review.** The full-test range and its wording are already in line with the best practice here. What's missing is a sense of how much data the range rests on, and anything between full tests. Since Bluebook's tests are the better predictor, Conti's Review should send students there for a score check and say so (`HOW_TO_SELL.md` §1 already makes this point).

### Practice formats

**Student-produced response.** College Board says about 25% of math questions are student-produced response [21]. The entry rules I could find come from third-party reproductions of the Bluebook directions, not College Board's own page: a decimal that doesn't fit is truncated or rounded at the fourth digit, so for 2/3, `.6666`, `.6667`, `0.666` and `0.667` are accepted while `0.66` and `.67` are not; mixed numbers aren't allowed [21]. `content/CONTENT_SPEC.md` already caps answers at 5 characters (6 with a minus sign). The input in `renderFreeResponseInput()` doesn't enforce that cap, has no preview, and accepts an answer only if it equals the key exactly, so `.6667` for 2/3 is marked wrong.

**Desmos.** Bluebook has Desmos built in for the whole math section [22]. Conti's Review loads `https://www.desmos.com/calculator` in an iframe the first time the panel opens. Desmos's API terms allow free use only for personal, non-commercial use or a 90-day trial, and define commercial use to include "any use of the API in an Application that is accessed by End Users in production" [23]. The commercial plans start at $100/month for up to 1,000 users [23]. Desmos's general terms say commercial integration needs a separate written agreement [23]. I could not find whether a plain iframe of the public calculator page counts as using the API. That needs an answer from Desmos (partnerships@desmos.com) before `paywall: true`. Separately, the iframe needs a connection, so "works offline" is true for practice but not for the calculator.

**Bluebook tools.** College Board lists the timer, calculator, reference sheet, Annotate, Mark for Review, Line Reader, Option Eliminator, Question Menu, Zoom and Color Contrast as tools available to everyone, with Highlight & Notes usable by keyboard and screen reader [20]. Conti's Review has most of these; Annotate (highlight and note) and the line reader are missing.

**Daily minimums.** College Board's free Question of the Day web app gives one official question a day in Math or Reading and Writing [35]. Pocket Prep's free tier includes a Question of the Day [10]. Conti's Review's daily plan set covers the same ground, and the reminder already says "a short set counts".

**Offline.** Bluebook needs a connection to start and submit a test, but survives drops in between [19]. Conti's Review's practice works fully offline, which is a real edge, apart from Desmos.

### Free tier and pricing

What worked elsewhere:

- Generous free, small paying share. Duolingo management said in May 2026 that about 12% of monthly users pay [27]. That's with a free tier that teaches the whole course.
- Taking free features away backfires. In August 2022 Quizlet moved Learn and Test behind its subscription, leaving free users five rounds of Learn and one practice test per set. Student papers covered the "boycott Quizlet" backlash [25]. Duolingo's 2025 switch from Hearts to Energy, which drains on every exercise rather than on mistakes, drew similar complaints from free users, though Duolingo says its data shows more learners complete lessons [26].
- Small fixed free pools. Pocket Prep's free tier is a fixed 25 to 50 questions plus three modes; premium is the full bank of 500 to 2,200 [10]. UWorld and Magoosh offer 7-day trials [13][36].
- One-time purchases can fund one developer. Anki's desktop and web versions are free. The paid iPhone app (one purchase, no subscription) is, in the developer's words, how they "put food on the table and support future development" [29].
- Low price and conversion. RevenueCat's 2025 report found that apps with high-priced subscriptions convert trials at almost 10%, against 4.3% for low-priced ones [28]. That's subscriptions and trials, not a one-time $2 pass, so it doesn't transfer directly. I found no data on how $1 to $5 one-time study products convert.

**What it means for Conti's Review.** The model in `HOW_TO_SELL.md` (25 a day, one test, three skills, two hours of pay later) avoids the Quizlet mistake because the limits ship with launch rather than being taken away later. One risk is in the code, not the research: the plan offers 15, 30, 45 and 60 minutes a day, and at the plan's own pace (71 s per R&W question, 95 s per math question in `js/plan.js`) a 45- or 60-minute daily set is more than 25 questions. A free student who picks 45 minutes can't finish their own plan without paying (*inference from the code*). See the note in section 3.

### Growth

What worked elsewhere:

- Expert content and SEO. Magoosh's founder called content marketing the company's first year of customer acquisition. They wrote long-tail posts about the GRE and reached 20,000 visits a month within 5 months from daily posts by a GRE expert. He also said conversions lag because readers need time to trust you [30]. PrepScholar gets about 46% of its traffic from Google search, by Semrush's estimate [31].
- Free, high-quality explanations. 7Sage's free Logic Games videos built its audience for nearly eight years [32].
- Community-maintained content. The AnKing deck grew on Reddit and is now maintained by 40+ people for, by their own count, over 100,000 medical students [34].
- Schools and counselors. The 2017 College Board and Khan Academy data linked 20 hours of Official SAT Practice to an average 115-point gain, and 6 to 8 hours to about 90 points [15]. That's correlational, from the partners themselves, but counselors and districts used it to push the tool for years. In February 2026 College Board added free Schoolhouse.world peer-tutoring bootcamps for the SAT, using official practice content [33].

**What it means for Conti's Review.** `HOW_TO_SELL.md` §4 already covers short video, Reddit, tutors, counselors and per-skill SEO pages. The research adds two points. The per-skill pages work when an expert writes them and publishes steadily, not as thin templates [30]. And a free, clearly useful asset (Khan's practice, 7Sage's videos, the AnKing deck) is what spreads. Conti's Review's equivalent is the free tier plus its wrong-answer explanations.

### Trust

**What worked elsewhere.** Big companies use guarantees and official partnerships (`HOW_TO_SELL.md` §2 covers why not to offer a guarantee). Magoosh publishes its predictor method [17]. DET states its practice range is less accurate than the real test [18]. Khan's results carry College Board's name [15]. Anki is open about how it's funded [29].

**What it means for Conti's Review.** A solo product can't borrow an institution's name. It can show its work: how the range is computed (already done), who makes it, how fast reported errors get fixed, and how it's funded ("one person, $2 per test date"). The fix log is the piece that doesn't exist yet (*inference*).

---

## 3. Concrete recommendations

Every item is free-tier unless marked. Measure each through the first-party analytics events in `LAUNCH_TODO.md` §1 and §3, which have to be built anyway.

### R1. Desmos: get an answer, keep a fallback (S, before launch)

- What: Email Desmos partnerships describing the use: an iframe of the public calculator inside a $2 practice app. Until they reply, keep a working plan B: a button that opens `desmos.com/calculator` in a new tab (linking out isn't embedding). Show "Calculator needs a connection" when offline instead of a blank panel.
- Where: `www/index.html` (calculator panel), `openCalc()` in `www/app.js`.
- Risk: If Desmos says the embed needs a plan, $100/month can't be carried by $2 passes at launch volumes (*inference*). Linking out keeps the practice value.
- Measure: Calculator opens per math session, and offline open attempts.

### R2. Review queue (M)

- What: Build a queue of questions whose latest attempt was wrong or skipped. Each item comes due after 1, then 3, then 7 days; a correct answer moves it up a step, a wrong one sends it back to the start; two correct answers on different days clear it. Show "N reviews due" on Home with a one-tap set of up to 10. The plan's review share in `js/plan.js` should draw from the same queue so the two never disagree. Optionally ask "Sure / Unsure" before revealing the answer, Brainscape style [9], and treat a correct "Unsure" like a miss for scheduling.
- Where: A new `www/js/review.js` registered on `session:finished` (rows from the question log), state under a new `sat-app:review` key added to `KEY` so it syncs; Home card next to `#home-plan-card`.
- Free or pass: Free. Review questions count toward the 25, like every other question, so the free tier stays as designed.
- Risk: Review piles grow and become a chore, a common Anki complaint (*inference*). Cap due items at 10 a day and drop the oldest from view.
- Measure: Share of missed questions later answered right; day-7 return for students with any reviews due.

### R3. Free-response entry that matches Bluebook (S)

*Update 24 Dec 2026: the repeating-decimal part is done on `main` (−0.666 and −0.667 now count for −2/3). The character limit, live preview and mixed-number message are still open.*

- What: Enforce the 5-character limit (6 with a minus sign) in the input. Show a live preview under the box ("Your answer: 3/4"). Reject mixed numbers like `1 1/2` with a short message. In `isCorrectAnswer()`, accept a decimal that is the key truncated or rounded to fill the box (for 2/3: `.6666`, `.6667`, `0.666`, `0.667`), and reject shorter ones (`.67`). Add a one-time tip on the first free-response question.
- Where: `renderFreeResponseInput()` and `isCorrectAnswer()` in `www/app.js`; a unit test case for 2/3 and −2/3.
- Risk: Low. Confirm the decimal rule against the directions inside Bluebook before shipping, since my source is a third-party reproduction [21].
- Measure: Free-response questions marked wrong whose value is within 0.001 of the key (should drop to near zero).

### R4. Desmos solutions in explanations (M, content work)

- What: Add an optional `desmos` field to math questions: two to four lines on how to solve it by graphing ("Graph y = x² − 5x + 6 and y = 2; read the x-values of the intersections"). Start with the core 501 questions and the skills where graphing is natural (systems, quadratics, nonlinear functions). Add a "Desmos-friendly" tag to filter practice.
- Where: `content/CONTENT_SPEC.md` (field definition), `scripts/check_questions.py` (validate it), `explanationHtml()` in `www/app.js` (render it under the explanation). Rebuild with `python3 scripts/build_bank.py` and bump `CACHE` in `www/sw.js`.
- Free or pass: The explanation is free with every question. The filter is just another way to spend the 25.
- Risk: Wrong Desmos steps damage trust more than a missing one. Check each solution in Desmos itself.
- Measure: Error reports on questions with a `desmos` field; accuracy on those skills before and after.

### R5. Streak freeze and one daily push (S + M)

- What: First, a free streak freeze: one is earned per 7-day streak, up to two held, used automatically on a missed day, with "Your freeze saved your 12-day streak" on the next open [1]. Then real reminders. For students who install the app, offer push after their first full day of practice (not on first open), at a time they choose. Rules: never more than one a day; no reminder if they already practised that day; rotate the wording so the same line never repeats in a week [4]; after three ignored reminders in a row, drop to one every few days; nothing between 22:00 and 07:00 local time.
- Where: Freeze in `bumpStats()` and `currentStreak()` in `www/app.js`. Push needs a subscription endpoint and a daily sender on the server (`server/app.py`, and `workers/` to keep the fallback in step), a `push` handler in `www/sw.js`, and VAPID keys kept on the Mac.
- Risk: iPhone students only get push if they install the app [7]. The Mac being off means a missed day of reminders, which is harmless. Guilt copy is the real risk (see section 4).
- Measure: Push opt-in rate; share of reminders followed by practice within two hours (Duolingo's success definition [4]); opt-outs.

### R6. Highlight, notes and line reader on passages (M)

- What: Let students highlight passage text and attach a short note, saved per question; add a line-reader band they can drag. Check that the app's text scales with browser zoom and that the dark theme meets contrast, which together cover Bluebook's Zoom and Color Contrast [20].
- Where: Passage rendering in `www/app.js`, styles in `www/styles.css`, storage under a `sat-app:` key.
- Risk: Text selection on phones is fiddly; test on iOS Safari and Android Chrome first.
- Measure: Highlight use per R&W session; accuracy on R&W with and without highlights (descriptive only).

### R7. Honest range with a data count (S–M)

- What: Under the full-test range, add "Based on 98 questions." Between full tests, show a practice-based range on the Insights screen only after enough data (say 150 questions per section, Magoosh's stability point [17]), labelled "Practice estimate" and wider than the full-test range. When it stops moving for two weeks, suggest "Take a Bluebook test to check it."
- Where: `ftEstimateHtml()` in `www/js/fulltest.js`; the practice range in `www/js/insights.js`.
- Risk: Two ranges that disagree confuse students. Show the full-test range first and explain the difference in one line.
- Measure: Collect students' real scores voluntarily after test day ("How did it go?") and compare with their last range.

### R8. Fixed-errors log and per-skill pages (S–M)

- What: A static page listing reported errors and fixes by date ("24 Dec: b-transitions-0412, the answer key was wrong, fixed"). Link it from the Report sheet's thank-you message and the landing page. For the per-skill pages already planned in `HOW_TO_SELL.md` §4, publish them on a steady schedule and write each as a short expert note with one worked question, not a template [30].
- Where: `www/fixes.html` (generated from a small JSON by a script in `scripts/`), `www/skills/*.html`.
- Risk: A long list of errors might look bad. A short time-to-fix makes it look good (*inference*).
- Measure: Visits to the log; error reports per 1,000 answers; search visits to skill pages.

### Note on the free tier (not a change to the price or the pay-later model)

The evidence doesn't argue against the $2 pass or the two-hour pay-later trial. It does argue for keeping the free tier's main loop whole (Quizlet [25], Duolingo Energy [26]). Today the plan lets a free student choose a 45- or 60-minute day, which the 25-question limit then cuts short. Two small fixes: show "Free plan: up to about 30 minutes a day" next to the longer options, or mark the 45 and 60 options "with the pass". Either keeps the limits real and stops the plan promising what the free tier won't deliver.

---

## 4. What not to copy

- Energy or hearts. Limiting free users by mistakes or by exercises turns studying into resource management, and Duolingo's change drew loud complaints [26]. A daily question count is easier to understand.
- Guilt notifications. Duolingo's owl gets away with passive-aggressive reminders as a brand joke. A $2 app from one person sending guilt to teens who already get a median 237 notifications a day [6] gets muted or uninstalled (*inference*). Same rule as the pay-later copy: no guilt.
- Leagues and public leaderboards. These need a large active user base to feel alive, and they rank minors publicly (*inference*). A private streak and progress do the job.
- Video for every question. Magoosh and 7Sage built video with teams over years [13][32]. For one person, short Desmos notes (R4) give more per hour.
- An AI tutor chat. It costs money per message, which $2 can't carry, and a wrong answer from a chatbot is worse than none (*inference*).
- Taking official content. OnePrep's bank draws on College Board's question bank [24], and 7Sage lost its free videos to an LSAC copyright request [32]. Conti's Review's original questions are worth more than a bigger bank.
- Score guarantees and auto-renewing subscriptions. Already ruled out in `HOW_TO_SELL.md` §2. Nothing found here changes that.
- Removing free features after launch. Quizlet's 2022 change is the cautionary example [25]. Decide the free tier once, at launch, and give early-access users their free pass as planned.

---

## 5. What I couldn't verify

- Most pages couldn't be opened from the research environment, including Duolingo's blog and research site and Khan Academy's blog. Figures come from search summaries of those pages.
- Whether Desmos treats an iframe of the public calculator as "use of the API" or as commercial integration. Only Desmos can answer this.
- The official College Board wording of the student-produced response rules (decimal truncation, mixed numbers), and whether Bluebook shows an answer preview. Both came from third-party sources.
- Any conversion rate for one-time study purchases under $5, or for "pay later" trials. None found.
- How OnePrep grew; the r/SAT origin story comes from one review site.
- The 21% "streak freeze reduces churn" figure that circulates online; I couldn't trace it to Duolingo.
- Whether Khan Academy's skill-level personalization still links to digital SAT scores.
- Current prices on vendor sites; snippets disagreed for Magoosh SAT, UWorld and Pocket Prep.

---

## 6. Sources

All seen 24 December 2026, mostly through search-result summaries (see the note at the top).

1. Duolingo Blog, "How the Duolingo streak builds habit." https://blog.duolingo.com/how-duolingo-streak-builds-habit
2. Duolingo Blog, streak research. https://blog.duolingo.com/duolingo-streak-research/ and https://blog.duolingo.com/improving-the-streak
3. Duolingo Blog, "Product lessons from Friend Streak." https://blog.duolingo.com/product-lessons-friend-streak/
4. Yancey, K. P. and Settles, B., "A Sleeping, Recovering Bandit Algorithm for Optimizing Recurring Notifications," KDD 2020. https://research.duolingo.com/papers/yancey.kdd20.pdf (DOI 10.1145/3394486.3403351)
5. Sensor Tower, "Duolingo's streak feature and app engagement." https://sensortower.com/blog/duolingo-streak-feature-app-engagement-growth
6. Common Sense Media, "Teens Are Bombarded with Hundreds of Notifications a Day" (26 Sep 2023). https://www.commonsensemedia.org/press-releases/teens-are-bombarded-with-hundreds-of-notifications-a-day
7. WebKit Blog, "Web Push for Web Apps on iOS and iPadOS" (Feb 2023). https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
8. Anki Manual FAQ, "What spaced repetition algorithm does Anki use?" https://docs.ankiweb.net/faqs/what-spaced-repetition-algorithm.html and FSRS benchmark https://expertium.github.io/Benchmark.html
9. Brainscape (Wikipedia and Brainscape research page). https://en.wikipedia.org/wiki/Brainscape and https://brainscape.com/research
10. Pocket Prep Help Center, "What do I get with Premium access?" https://help.pocketprep.com/en/articles/3697228-what-do-i-get-with-premium-access and FAQ https://www.pocketprep.com/frequently-asked-questions/
11. Van der Kleij, F. M., Feskens, R. C. W. and Eggen, T. J. H. M. (2015), "Effects of Feedback in a Computer-Based Learning Environment on Students' Learning Outcomes: A Meta-Analysis," Review of Educational Research 85(4), 475–511. doi:10.3102/0034654314564881
12. UWorld College Prep, "SAT and ACT Prep Questions: Explanations Are Your Secret Weapon." https://collegeprep.uworld.com/blog/sat-and-act-prep-questions-explanations-are-your-secret-weapon/ and Student Doctor Network thread https://forums.studentdoctor.net/threads/aamc-questions.1416091
13. Magoosh plans, SAT and GRE. https://sat.magoosh.com/plans and https://gre.magoosh.com/plans
14. Khan Academy Blog, "How should people practice on Khan Academy?" https://blog.khanacademy.org/?p=963 and Help Center, mastery levels https://support.khanacademy.org/hc/en-us/articles/5548760867853
15. College Board Newsroom, "New data links 20 hours of personalized Official SAT Practice on Khan Academy to 115-point average score gains" (8 May 2017). https://newsroom.collegeboard.org/new-data-links-20-hours-personalized-official-sat-practice-khan-academy-115-point-average-score
16. Rohrer, D., Dedrick, R. F., Hartwig, M. K. and Cheung, C.-N. (2020), "A Randomized Controlled Trial of Interleaved Mathematics Practice," Journal of Educational Psychology; What Works Clearinghouse entry https://ies.ed.gov/ncee/wwc/Study/88770 ; later study with null year-end effect, NBER w31853 https://nber.org/system/files/working_papers/w31853/w31853.pdf
17. Magoosh Help, "How does the GRE Score Predictor work? Is it accurate?" https://magoosh.zendesk.com/hc/en-us/articles/203445619 and GMAT Club thread https://gmatclub.com/forum/mangoosh-question-set-168619.html
18. Duolingo English Test Blog, "3 ways we improved the DET practice test." https://blog.englishtest.duolingo.com/3-ways-we-improved-the-det-practice-test and DET test-taker guide https://englishtest-static.duolingo.com/media/resources/test-taker-guide/DET%20Guide%20EN.pdf
19. College Board, "My Practice 101." https://satsuite.collegeboard.org/practice/my-practice-101 ; Bluebook Help, "Does my device need to connect to the internet?" https://bluebook.collegeboard.org/help-center/does-my-device-need-connect-internet ; practice-vs-real gap (third party) https://thetestadvantage.com/blog/is-the-real-sat-harder-than-bluebook
20. Bluebook, "Accessing Bluebook Features and Content." https://bluebook.collegeboard.org/students/accommodations-assistive-technology/accessing-bluebook-features-content and SAT Suite Help, built-in accommodations https://satsuite.collegeboard.org/help-center/which-accommodations-built-into-delivered-through-bluebook
21. College Board, "Student-Produced Response" (math). https://satsuite.collegeboard.org/digital/whats-on-the-test/math/student-produced ; reproduced directions with the 2/3 table (third party) https://exam.satpanda.com/exam/explanation.php?type=math&examid=mt6&section=2&no=22 ; Open Exam Prep, SPR syntax https://open-exam-prep.com/study-guides/sat-math/introduction/pacing-spr-tactics
22. Method Learning, "The power of Desmos on the digital SAT math section." https://www.methodlearning.com/blog/the-power-of-desmos-on-the-digital-sat-math-section ; Achievable, Desmos on the SAT https://achievable.me/exams/act/resources/how-to-use-the-desmos-sat-calculator/
23. Desmos API Terms https://www.desmos.com/api-terms ; Desmos Help, "API Plans for Commercial Use" https://help.desmos.com/hc/en-us/articles/49078363315725-API-Plans-for-Commercial-Use ; Desmos Terms of Service https://www.desmos.com/terms
24. OnePrep reviews on Trustpilot https://ca.trustpilot.com/review/oneprep.xyz ; PrepMaven, OnePrep review (updated 9 Nov 2026) https://prepmaven.com/blog/test-prep/oneprep-sat-review/ ; OnePrep question set page https://oneprep.xyz/question-set/sat-suite-question-bank
25. Student press on Quizlet's 2022 change: https://thendbcatalyst.com/10077/news/quizlet-moves-many-popular-features-to-payment-plan and https://pawebpage.com/3269/opinions/quizlets-paywall-proves-that-students-are-its-last-priority
26. Duolingo Blog, "Duolingo Energy." https://blog.duolingo.com/duolingo-energy/ and Android Authority https://androidauthority.com/quitting-duolingo-energy-system-3599842
27. Duolingo Q1 2026 shareholder release (SEC 8-K) https://www.sec.gov/Archives/edgar/data/0001562088/000162828026029790/q1fy26duolingo3-31x26share.htm and earnings call highlights https://finance.yahoo.com/markets/stocks/articles/duolingo-q1-earnings-call-highlights-231306569.html
28. RevenueCat, State of Subscription Apps 2025. https://www.revenuecat.com/state-of-subscription-apps-2025
29. Anki Manual FAQ, "Why does AnkiMobile cost more than a typical mobile app?" https://docs.ankiweb.net/faqs/why-does-ankimobile-cost-more-than-a-typical-mobile-app.html and "How can I donate?" https://docs.ankiweb.net/faqs/how-can-i-donate.html
30. Sramana Mitra, "A Textbook Case Study of Capital Efficient Entrepreneurship: Bhavin Parikh, CEO of Magoosh" (Parts 4–5, Apr–May 2015). https://www.sramanamitra.com/2015/04/30/a-textbook-case-study-of-capital-efficient-entrepreneurship-bhavin-parikh-ceo-of-magoosh-part-4/ ; Mixergy interview https://mixergy.com/interviews/bhavin-parikh-magoosh-interview/
31. Semrush, prepscholar.com traffic overview (estimate). https://cw.semrush.com/website/prepscholar.com/overview
32. 7Sage, About https://7sage.com/about-us and "Our free logic game videos" https://7sage.com/discussion/28706/our-free-logic-game-videos/
33. College Board Newsroom, free peer-to-peer SAT tutoring with Schoolhouse.world (Feb 2026). https://newsroom.collegeboard.org/free-peer-to-peer-sat-tutoring-schoolhouse-world
34. AnkiHub Community, "What is the AnKing Step Deck?" https://community.ankihub.net/t/lesson-2-what-is-the-anking-step-deck/595871
35. SAT Suite Help Center, "How does Question of the Day work?" https://satsuite.collegeboard.org/help-center/how-does-question-day-work
36. UWorld, SAT self-assessment and question bank pages. https://collegeprep.uworld.com/sat/self-assessment-practice-test and https://collegeprep.uworld.com/sat/question-bank
