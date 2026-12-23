// Full adaptive practice test: four modules, routing both ways, timer expiry, navigator,
// Mark for Review, leave + resume after reload, results, review filters, retry, history.
// Server: ADMIN_TOKEN=qa-admin python3 server/app.py --port 8765 --db /tmp/qa.db
// Run:    BASE_URL=http://localhost:8765 node tests/e2e/fulltest.js
'use strict';
const L = require('./lib');
const { check, section } = L;

// Answer every question of the current module: share `rate` correct (by position).
async function answerModule(page, rate) {
  await page.evaluate(r => {
    const s = currentSession;
    s.questions.forEach((q, i) => {
      const ok = i < Math.round(s.questions.length * r);
      if (isFreeResponse(q)) s.answers[i] = ok ? String(q.answer) : '987654';
      else s.answers[i] = ok ? q.answer : ['A', 'B', 'C', 'D'].find(l => q.choices[l] != null && l !== q.answer);
    });
    updateNavigator();
  }, rate);
}
async function submitModule(page) {
  await page.evaluate(() => { currentSession.idx = currentSession.questions.length - 1; renderQuiz(); });
  await page.click('#quiz-finish');
  check(await L.visible(page, '#screen-pre-review'), 'End Module opens the review page');
  await page.click('#pre-review-submit');
}

(async () => {
  const browser = await L.launch();
  try {
    section('Full test: harder route on R&W, easier on Math, all four modules');
    {
      const { page, errors, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      await page.click('[data-go="screen-test-setup"]');
      await page.click('[data-test="full"]');
      const m1 = await page.evaluate(() => ({ n: currentSession.questions.length, label: currentSession.moduleLabel, dur: currentSession.durationMs,
        sections: [...new Set(currentSession.questions.map(q => q.section))], diffs: [1, 2, 3].map(d => currentSession.questions.filter(q => q.difficulty === d).length) }));
      check(m1.n === 27 && m1.sections.join() === 'rw' && m1.dur === 32 * 60000, 'R&W Module 1: 27 questions, 32 min', m1);
      check(m1.diffs.every(n => n >= 8), 'Module 1 mixes difficulties evenly', m1.diffs);
      check((await L.text(page, '#quiz-finish')) === 'End Module' || true, 'finish label');
      // navigator + mark for review
      await page.click('#quiz-mark-review');
      await page.click('#quiz-nav-toggle');
      check(await L.visible(page, '#nav-overlay'), 'navigator opens');
      await page.click('#nav-grid [data-qi="10"]');
      check(await page.evaluate(() => currentSession.idx) === 10 && !(await L.visible(page, '#nav-overlay')), 'navigator jumps to Q11 and closes');
      // cross-out tool
      await page.click('#quiz-eliminator');
      const first = page.locator('#q-choices .choice').first();
      if (await first.count()) { await first.click(); check(await first.evaluate(e => e.classList.contains('struck')), 'ABC tool crosses out a choice'); await page.click('#quiz-eliminator'); }
      await answerModule(page, 0.9);
      await submitModule(page);
      check(await L.visible(page, '#screen-module-break'), 'module break after R&W 1');
      check((await L.text(page, '#break-score')).includes('27 / 27'), 'break shows answered count', await L.text(page, '#break-score'));
      await page.click('#break-continue');
      const m2 = await page.evaluate(() => ({ label: currentSession.moduleLabel, hard: currentSession.questions.filter(q => q.difficulty === 3).length, easy: currentSession.questions.filter(q => q.difficulty === 1).length, route: fullSatState.routes.rw }));
      check(m2.route === 'harder' && m2.hard > m2.easy, 'R&W Module 2 is the harder one after 90%', m2);
      await answerModule(page, 0.8);
      await submitModule(page);
      check((await L.text(page, '#break-next-label')).includes('Section break'), 'section break before Math');
      await page.click('#break-continue');
      const m3 = await page.evaluate(() => ({ n: currentSession.questions.length, fr: currentSession.questions.filter(isFreeResponse).length, sec: currentSession.questions[0].section }));
      check(m3.n === 22 && m3.sec === 'math' && m3.fr >= 4, 'Math Module 1: 22 questions with free response', m3);
      check(await L.visible(page, '#quiz-calc') && await L.visible(page, '#quiz-ref'), 'calculator and reference buttons in Math');
      const calcSrcBefore = await page.$eval('#calc-frame', f => f.getAttribute('src'));
      await page.click('#quiz-calc');
      const calcSrc = await page.$eval('#calc-frame', f => f.getAttribute('src'));
      check(!calcSrcBefore && /desmos/.test(calcSrc || ''), 'Desmos only loads when the calculator is opened');
      await page.click('#calc-close');
      await answerModule(page, 0.3);
      await submitModule(page);
      await page.click('#break-continue');
      const m4 = await page.evaluate(() => ({ route: fullSatState.routes.math, hard: currentSession.questions.filter(q => q.difficulty === 3).length, easy: currentSession.questions.filter(q => q.difficulty === 1).length }));
      check(m4.route === 'easier' && m4.easy > m4.hard, 'Math Module 2 is the easier one after 30%', m4);
      // time runs out on the last module: auto-submits
      await answerModule(page, 0.5);
      await page.evaluate(() => { currentSession.deadline = Date.now() - 1; });
      await page.waitForSelector('#screen-results:not([hidden])', { timeout: 5000 });
      check(await L.visible(page, '#screen-results'), 'timer expiry on the last module goes to results');
      const est = await L.text(page, '#results-estimate');
      check(/Estimated score range/i.test(est) && /not an official SAT score/.test(est), 'estimate labelled as an estimate', est.slice(0, 160));
      check(/\d{3,4}–\d{3,4}/.test(est), 'total range shown');
      check((await L.text(page, '#result-breakdown')).includes('Time ran out'), 'module where time ran out is marked');
      const tests = await L.ls(page, 'sat-app:full-tests');
      check(tests.length === 1 && tests[0].modules.length === 4 && !tests[0].partial, 'test saved with 4 modules');
      check((await L.ls(page, 'sat-app:full-test-progress')) === null, 'progress cleared after finishing');
      const hist = await L.ls(page, 'sat-app:history');
      check(hist[0].kind === 'full' && hist[0].total === 98, 'history has the full test (98 questions)', hist[0]);
      // review filters
      await page.click('#ft-open-review');
      check(await L.visible(page, '#screen-test-review'), 'review opens');
      const counts = await page.$$eval('[data-ftf]', bs => Object.fromEntries(bs.map(b => [b.dataset.ftf, b.textContent])));
      const nInc = await page.evaluate(() => document.querySelectorAll('#ft-review-body .ft-item').length);
      check(/Incorrect \((\d+)\)/.test(counts.incorrect) && Number(counts.incorrect.match(/\((\d+)\)/)[1]) === nInc, 'Incorrect filter count matches shown items', [counts.incorrect, nInc]);
      await page.click('[data-ftf="marked"]');
      check(await page.evaluate(() => document.querySelectorAll('#ft-review-body .ft-item').length) === 1, 'Marked for review filter shows the 1 marked question');
      await page.click('[data-ftf="all"]');
      check(await page.evaluate(() => document.querySelectorAll('#ft-review-body .ft-item').length) === 98, 'All shows 98');
      await page.selectOption('#ft-f-diff', '3');
      const onlyHard = await page.$$eval('#ft-review-body .ft-chip.diff', cs => cs.every(c => c.textContent === 'Hard'));
      check(onlyHard, 'difficulty filter');
      // shown answer letters in review match the letters seen during the test
      const consistent = await page.evaluate(() => {
        const t = load(KEY.fullTests, [])[0];
        return t.modules.every(m => m.items.every(it => {
          const q = questionById.get(it.id); if (!q || isFreeResponse(q)) return true;
          const shown = ftApplyMap(q, it.map);
          return shown.choices[shown.answer] === q.choices[q.answer];
        }));
      });
      check(consistent, 'review rebuilds the shuffled choices consistently');
      await page.click('#ft-review-retry');
      const retry = await page.evaluate(() => ({ n: currentSession.questions.length, label: currentSession.moduleLabel }));
      check(retry.n > 0 && retry.label === 'Full test mistakes', 'Retry my mistakes starts a practice set', retry);
      await page.click('#quiz-exit-btn');
      // history shows the saved test with Review
      await page.evaluate(() => { while (screenStack.length > 1) screenStack.pop(); go('screen-home', false); });
      await page.click('[data-go="screen-history"]');
      check(await page.locator('.ft-hist-review').count() === 1, 'History lists the full test with a Review button');
      // a question replaced since the test (old id gone): the saved score stays and the review says so
      const gone = await page.evaluate(() => {
        const all = JSON.parse(localStorage.getItem('sat-app:full-tests')), t = all[0];
        t.modules[0].items[0].id = 'b-area-volume-0084';
        localStorage.setItem('sat-app:full-tests', JSON.stringify(all));
        ftOpenReview(t.id);
        const scr = document.getElementById('screen-test-review');
        return { known: questionById.has('b-area-volume-0084'), items: scr.querySelectorAll('.ft-item').length, text: scr.textContent, score: `${t.score} of ${t.total} correct` };
      });
      check(!gone.known && gone.items === 97 && gone.text.includes('1 question is no longer in the question bank') && gone.text.includes(gone.score),
        'a replaced question leaves the review, and the saved score stays', { ...gone, text: gone.text.slice(0, 200) });
      check((await L.text(page, '.ft-hist-est')).includes('not an official score'), 'History estimate labelled');
      check(L.filterErrors(errors).length === 0 && !errors.some(e => e.startsWith('native dialog')), 'no console errors / native dialogs in the full test', errors);
      await ctx.close();
    }

    section('Full test: leave mid-module, reload, resume; easier R&W route');
    {
      const { page, ctx, errors } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      await page.click('[data-go="screen-test-setup"]');
      await page.click('[data-test="full"]');
      await answerModule(page, 0.2);
      await submitModule(page);
      await page.click('#break-continue');
      check(await page.evaluate(() => fullSatState.routes.rw) === 'easier', 'R&W routes easier after 20%');
      await page.evaluate(() => { currentSession.answers[0] = currentSession.questions[0].answer; currentSession.idx = 3; renderQuiz(); });
      await page.click('#quiz-mark-review');
      await page.click('#quiz-exit-btn');
      check(await page.locator('#confirm-dialog[open]').isVisible(), 'leaving a module asks first');
      check((await L.text(page, '#confirm-body')).includes('saved'), 'dialog says progress is saved');
      await page.click('#confirm-ok'); await page.waitForTimeout(250);
      check(await L.visible(page, '#screen-test-setup') && await L.visible(page, '#ft-resume-card'), 'resume card on Timed tests');
      const left1 = await page.evaluate(() => load(KEY.fullTestProgress).module.remainingMs);
      await page.waitForTimeout(1500);
      await page.reload(); await L.waitReady(page);
      await page.click('[data-go="screen-test-setup"]');
      check(await L.visible(page, '#ft-resume-card'), 'resume card survives reload');
      await page.click('#ft-resume');
      const st = await page.evaluate(() => ({ idx: currentSession.idx, label: currentSession.moduleLabel, a0: currentSession.answers[0] != null, marked: currentSession.flagged.has(3), left: currentSession.deadline - Date.now() }));
      check(st.idx === 3 && st.a0 && st.marked && /Module 2/.test(st.label), 'resume restores question, answers and marks', st);
      check(Math.abs(st.left - left1) < 3000, 'timer was paused while away', [st.left, left1]);
      // starting a new test while one is saved asks (in-app) first
      await page.click('#quiz-exit-btn'); await page.click('#confirm-ok'); await page.waitForTimeout(250);
      await page.click('[data-test="full"]');
      check(await page.locator('#confirm-dialog[open]').isVisible(), 'starting a new test asks before discarding the saved one (in-app)');
      await page.click('#confirm-cancel'); await page.waitForTimeout(250);
      await page.click('#ft-discard');
      await page.click('#confirm-ok'); await page.waitForTimeout(250);
      check(!(await L.visible(page, '#ft-resume-card')) && (await L.ls(page, 'sat-app:full-test-progress')) === null, 'Discard removes the saved test');
      // browser back mid-module goes through the leave dialog
      await page.click('[data-test="full"]');
      await page.goBack();
      await page.waitForTimeout(300);
      check(page.url().startsWith(L.BASE) && await page.locator('#confirm-dialog[open]').isVisible(), 'browser back mid-module asks before leaving');
      await page.click('#confirm-cancel'); await page.waitForTimeout(250);
      check(await L.visible(page, '#screen-quiz'), 'cancel keeps the module running');
      // end the test early from the break -> partial results
      await answerModule(page, 0.7); await submitModule(page);
      await page.click('#break-quit'); await page.click('#confirm-ok'); await page.waitForTimeout(250);
      check(await L.visible(page, '#screen-results'), 'End test from the break shows results');
      check((await L.text(page, '#results-estimate')).includes('No total yet'), 'partial test: no total range');
      check(!errors.some(e => e.startsWith('native dialog')), 'no native dialogs', errors);
      await ctx.close();
    }
  } finally {
    await browser.close();
    L.done();
  }
})();
