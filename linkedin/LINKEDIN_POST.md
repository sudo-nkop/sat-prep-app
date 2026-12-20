# LinkedIn material: SAT Practice app

Check before posting:
- **Live link.** I assumed GitHub Pages serves it at `https://sudo-nkop.github.io/sat-prep-app/`. I couldn't open that address from my sandbox, so load it yourself before you share it.
- **Your story.** Lines in [brackets] are for you to fill in: why you built it and who uses it. I left them blank on purpose so I wouldn't make anything up about you.

---

## 1. "Projects" section entry (Profile → Add section → Projects)

**Project name**
SAT Practice: an offline Digital SAT prep app

**Project URL**
https://sudo-nkop.github.io/sat-prep-app/

**Description** (about 1,100 characters, well under LinkedIn's 2,000 limit)

> A free SAT prep app that runs in the browser, installs on a phone, and works offline. I built it in plain HTML, CSS and JavaScript, with no framework and no build step.
>
> • 980 practice questions (593 Math, 387 Reading & Writing) across 40+ topics, tagged by difficulty, with a worked explanation for each one. Math is typeset with KaTeX.
> • Three modes: untimed practice with filters, timed section tests, and endless mode. There is also a full 98-question practice test that follows the Digital SAT layout: four modules, with real timing and breaks.
> • Test tools copied from the real exam: a built-in Desmos calculator, a formula reference sheet, Mark for Review, a question navigator and an answer eliminator.
> • Tracking for streaks, accuracy, session history and time per question, with CSV export. Progress is saved only on the device.
> • It installs as a PWA, with a service worker for offline use. A Capacitor script builds an Android APK.
> • Every question has a Report button that opens a GitHub issue. A GitHub Actions workflow then drafts a fix as a pull request, and I review it before merging. Most of the 50+ commits so far are question fixes from that loop.

**Skills to tag**
JavaScript · HTML5 · CSS · Progressive Web Apps (PWA) · Service Workers · GitHub Actions · Capacitor · UX Design · Educational Technology

**Media to attach** (in this order)
1. `1-home-dashboard.png`
2. `2-practice-with-explanation.png`
3. `3-timed-test.png`
4. `6-mobile.png`

---

## 2. Feed post: short version

> I built a free SAT prep app.
>
> [One sentence on why: e.g. "I was studying for the SAT and the free options were either ad-heavy or didn't look like the real test."]
>
> It has 980 questions with step-by-step explanations, timed sections that use the Digital SAT format, a full 98-question practice test, and a built-in Desmos calculator. It also works offline and installs on your phone like a normal app.
>
> I wrote it in plain HTML, CSS and JavaScript, with no framework. It's free and has no account or ads, and your progress stays on your device.
>
> Try it: https://sudo-nkop.github.io/sat-prep-app/
>
> If a question looks wrong, hit "Report". That files an issue on GitHub, and I fix it.
>
> #SAT #WebDevelopment #JavaScript #EdTech #BuildInPublic

---

## 3. Feed post: longer, more technical version

> I've been building an SAT practice app on the side, and it's at a point where I'm happy to share it.
>
> [Why you started: one or two sentences.]
>
> What it does:
> → 980 questions across Math and Reading & Writing, each with a worked explanation
> → Practice, timed, and endless modes, plus a full four-module practice test that uses Digital SAT timing
> → The tools from the real test: Desmos calculator, reference sheet, mark-for-review, answer eliminator
> → Streaks, accuracy, history, and time per question, exportable to CSV
>
> How it's built:
> → Plain HTML/CSS/JS, one script file, no framework, no build step
> → Installable PWA that works offline through a service worker; an Android APK build through Capacitor
> → KaTeX for math rendering, served locally so it works offline
> → Hosted for free on GitHub Pages, and every merge to main deploys automatically
>
> The part I'm proudest of is the quality loop. A question bank this size always has mistakes: a wrong answer key, a missing table, a confusing prompt. Each question has a Report button that opens a GitHub issue. A GitHub Actions workflow reads the issue and drafts a fix as a pull request, and I review every one before it's merged. Most of the commit history is that loop doing its job.
>
> [Optional: who's using it, or what you learned.]
>
> Try it: https://sudo-nkop.github.io/sat-prep-app/
> Code: https://github.com/sudo-nkop/sat-prep-app [only if the repo is public]
>
> #SAT #JavaScript #PWA #GitHubActions #EdTech

---

## 4. Image alt text (LinkedIn → image → "Alt text")

- **1-home-dashboard:** Dark-themed home screen of the SAT Practice app showing a day streak, questions answered and accuracy, above tiles for Practice, Timed Test, Endless, Cheatsheets, History and Import.
- **2-practice-with-explanation:** A practice math question marked Correct, with the right answer highlighted in green and the worked explanation below it.
- **3-timed-test:** A timed Reading & Writing question in a Digital-SAT-style interface, with a countdown timer, a Mark for Review button and a question navigator.
- **4-results-review:** The results screen after a 10-question session, showing the score and a review of each question with the correct answer and an explanation.
- **5-cheatsheets:** The Cheatsheets screen listing guides for math formulas, grammar rules, reading strategy and test day.
- **6-mobile:** The app's home screen on an Android phone.

---

## 5. Tips

- Attach the screenshots straight to the post rather than relying only on the link preview. Posts with native images usually get more reach than a bare link.
- Some people put the link in the first comment instead of the post body, because LinkedIn may show posts with outside links to fewer people.
- Use 3 to 5 hashtags at most.
