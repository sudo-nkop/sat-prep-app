// Onboarding, home screen, navigation and the daily plan.
// Server: ADMIN_TOKEN=qa-admin python3 server/app.py --port 8765 --db /tmp/qa.db
// Run:    BASE_URL=http://localhost:8765 node tests/e2e/onboarding_home.js
'use strict';
const L = require('./lib');
const { check, section } = L;

(async () => {
  const browser = await L.launch();
  try {
    // ---------------------------------------------------------------- 1. onboarding
    section('Onboarding: first run');
    {
      const { page, errors, ctx } = await L.openApp(browser, { date: '2026-12-22T10:00:00' });
      await page.waitForSelector('#screen-onboarding:not([hidden])', { timeout: 5000 }).catch(() => {});
      check(await L.visible(page, '#screen-onboarding'), 'onboarding shows on first run');
      check(await page.locator('#ob-next').isDisabled(), 'Continue disabled with no date');
      check(await L.visible(page, '#ob-login'), 'log-in link present');
      check(!(await L.visible(page, '#back-btn')), 'no top-bar back button on onboarding');

      // today is not allowed
      await page.fill('#ob-date', '2026-12-22');
      check(await page.locator('#ob-next').isDisabled(), 'today rejected');
      check((await L.text(page, '#ob-date-note')).includes('after today'), 'today shows "Pick a date after today"', await L.text(page, '#ob-date-note'));
      await page.fill('#ob-date', '2026-01-10');
      check(await page.locator('#ob-next').isDisabled(), 'past date rejected');
      // > 548 days typed in (the max attribute is only a hint for the picker)
      await page.fill('#ob-date', '2031-06-07');
      check(await page.locator('#ob-next').isDisabled(), 'date more than 548 days out rejected');
      // a far-future date must not freeze the summary step
      await page.fill('#ob-date', '9999-12-31');
      const t0 = Date.now();
      if (!(await page.locator('#ob-next').isDisabled())) { await page.click('#ob-next'); await page.click('#ob-next'); }
      check(Date.now() - t0 < 3000, 'year-9999 date does not hang the UI', Date.now() - t0);
      await page.reload(); await L.waitReady(page);
      await page.waitForSelector('#screen-onboarding:not([hidden])');

      // valid booked date
      await page.fill('#ob-date', '2027-03-13');
      check(!(await page.locator('#ob-next').isDisabled()), 'valid date enables Continue');
      check((await L.text(page, '#ob-date-note')).startsWith('81 days to go'), 'days-to-go note', await L.text(page, '#ob-date-note'));
      await page.click('#ob-next');
      check(await L.visible(page, '.ob-targets'), 'step 2: target + minutes');
      await page.click('[data-target="1400"]');
      await page.click('[data-minutes="45"]');
      check(await page.locator('[data-target="1400"]').getAttribute('aria-checked') === 'true', 'target selection reflected in aria-checked');
      await page.click('#ob-back');
      check((await page.inputValue('#ob-date')) === '2027-03-13', 'Back keeps the chosen date');
      await page.click('#ob-next'); await page.click('#ob-next');
      check((await L.text(page, '.ob-big')).trim() === '81', 'summary shows 81 days', await L.text(page, '.ob-big'));
      await page.click('#ob-next');
      check(await L.visible(page, '#screen-home'), 'Start my plan lands on Home');
      const plan = await L.ls(page, 'sat-app:plan');
      check(plan && plan.testDate === '2027-03-13' && plan.booked === true && plan.target === 1400 && plan.minutes === 45, 'plan saved', plan);
      check((await L.text(page, '.dawn-title')).includes('81 days'), 'countdown card shows 81 days', await L.text(page, '.dawn-title'));
      const sunY = await page.$eval('.dawn-sun', el => el.style.getPropertyValue('--sun-y'));
      check(sunY === '-22.0%', 'sun sits low on day 1', sunY);
      check(L.filterErrors(errors).length === 0, 'no console errors (booked flow)', errors);
      await ctx.close();
    }

    section('Onboarding: unbooked, skip, reload mid-way, log-in link');
    {
      const { page, ctx } = await L.openApp(browser, { date: '2026-12-22T10:00:00' });
      await page.waitForSelector('#screen-onboarding:not([hidden])');
      await page.click('#ob-unbooked');
      const v = await page.inputValue('#ob-date');
      check(v === '2027-02-20', 'unbooked defaults to the first Saturday 8+ weeks out', v);
      check(await page.locator('#ob-date').isDisabled(), 'date field disabled when unbooked');
      await page.click('#ob-next');
      // reload mid-onboarding: nothing saved, onboarding starts over
      await page.reload(); await L.waitReady(page);
      await page.waitForSelector('#screen-onboarding:not([hidden])');
      check(await L.ls(page, 'sat-app:plan') === null, 'reload mid-onboarding saves nothing and restarts');
      await page.click('#ob-unbooked'); await page.click('#ob-next'); await page.click('#ob-next'); await page.click('#ob-next');
      const plan = await L.ls(page, 'sat-app:plan');
      check(plan && plan.booked === false && plan.testDate === '2027-02-20', 'unbooked plan saved', plan);
      check((await L.text(page, '.dawn-date')).includes('not booked yet'), 'home card says not booked yet');
      await ctx.close();
    }
    {
      const { page, ctx } = await L.openApp(browser);
      await page.waitForSelector('#screen-onboarding:not([hidden])');
      await page.click('#ob-skip');
      check(await L.visible(page, '#screen-home'), 'Skip goes Home');
      check((await L.ls(page, 'sat-app:plan') || {}).skipped === true, 'skip stored');
      check((await L.text(page, '.dawn-title')).includes('When is your SAT'), 'home card invites to set a date after skip');
      await page.reload(); await L.waitReady(page);
      check(!(await L.visible(page, '#screen-onboarding')), 'skip is remembered after reload');
      await page.click('[data-plan="onboard"]');
      check(await L.visible(page, '#screen-onboarding'), '"Set up my plan" reopens onboarding');
      await ctx.close();
    }
    {
      const { page, ctx } = await L.openApp(browser);
      await page.waitForSelector('#screen-onboarding:not([hidden])');
      await page.click('#ob-login');
      check(await L.visible(page, '#screen-account'), 'log-in link opens Account');
      await page.click('#back-btn');
      check(await L.visible(page, '#screen-home'), 'back from Account lands on Home');
      await ctx.close();
    }

    // ---------------------------------------------------------------- 2. home
    section('Home: tiles, back navigation, browser back');
    {
      const { page, errors, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      const tiles = await page.$$eval('#screen-home [data-go]', els => els.map(e => e.dataset.go));
      for (const target of tiles) {
        await page.click(`#screen-home [data-go="${target}"]`);
        check(await L.visible(page, '#' + target), `tile opens ${target}`);
        await page.click('#back-btn');
        check(await L.visible(page, '#screen-home'), `back from ${target} returns Home`);
      }
      // header buttons
      await page.click('#settings-btn');
      check(await L.visible(page, '#screen-settings'), 'gear opens Settings');
      await page.click('#account-btn');
      check(await L.visible(page, '#screen-account'), 'person icon opens Account');
      // browser / hardware back walks the in-app stack instead of leaving the app
      await page.goBack().catch(() => {});
      await page.waitForTimeout(300);
      check(page.url().startsWith(L.BASE) && await L.visible(page, '#screen-settings'), 'browser back: Account -> Settings', await L.currentScreen(page));
      await page.goBack().catch(() => {});
      await page.waitForTimeout(300);
      check(page.url().startsWith(L.BASE) && await L.visible(page, '#screen-home'), 'browser back: Settings -> Home', await L.currentScreen(page));
      // in-app back then browser forward/back don't break the stack
      await page.click('[data-go="screen-history"]');
      await page.click('#back-btn');
      await page.waitForTimeout(200);
      check(await L.visible(page, '#screen-home') && await page.locator('#back-btn').isHidden(), 'in-app back to Home hides back button');
      check(L.filterErrors(errors).length === 0, 'no console errors on navigation', errors);
      await ctx.close();
    }

    section('Home: stat tiles and weakest-skill card before / after 20 answers');
    {
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      check((await L.text(page, '#stat-accuracy')).trim() === '—', 'accuracy blank with no answers');
      check((await L.text(page, '#home-insights-card')).includes('Answer 20 questions'), 'insights locked before 20 answers');
      // seed a log: 12 wrong of 15 in one skill + 10 right elsewhere (25 answers)
      await page.evaluate(() => {
        const now = Date.now();
        const rows = [];
        const sk = allQuestions.filter(q => q.topic === 'transitions').slice(0, 15);
        sk.forEach((q, i) => rows.push({ sid: now - 1000, t: now - 1000, mode: 'Practice', id: q.id, section: q.section, topic: q.topic, difficulty: q.difficulty, given: 'A', result: i < 12 ? 'Incorrect' : 'Correct', sec: 40, total: 600 }));
        allQuestions.filter(q => q.topic === 'linear-equations-one-var').slice(0, 10).forEach(q => rows.push({ sid: now - 1000, t: now - 1000, mode: 'Practice', id: q.id, section: q.section, topic: q.topic, difficulty: q.difficulty, given: q.answer, result: 'Correct', sec: 40, total: 600 }));
        localStorage.setItem('sat-app:question-log', JSON.stringify(rows));
        localStorage.setItem('sat-app:history', JSON.stringify([{ when: now - 1000, mode: 'practice', kind: null, score: 13, total: 25, durationMs: 600000 }]));
        refreshHome();
      });
      const card = await L.text(page, '#home-insights-card');
      check(/You miss 80% of Transitions questions/.test(card), 'weakest-skill card: 12/15 = 80% of Transitions', card.trim().slice(0, 120));
      check((await L.text(page, '#stat-accuracy')).trim() === '52%', 'accuracy tile 13/25 = 52%', await L.text(page, '#stat-accuracy'));
      check((await L.text(page, '#stat-questions')).trim() === '25', 'answered tile = 25');
      await page.click('#home-insights-card [data-ins-drill]');
      const drill = await page.evaluate(() => ({ n: currentSession.questions.length, topics: [...new Set(currentSession.questions.map(q => q.topic))], label: currentSession.moduleLabel }));
      check(drill.n === 10 && drill.topics.length === 1 && drill.topics[0] === 'transitions', 'Practice these 10 drills Transitions only', drill);
      await ctx.close();
    }

    // ---------------------------------------------------------------- 4. daily plan
    section('Daily plan: set, progress, rollover, test day, change date');
    {
      const plan = { v: 1, testDate: '2027-02-20', booked: true, target: 1300, minutes: 15, startDate: '2026-12-22', createdAt: '2026-12-22' };
      const { page, ctx } = await L.openApp(browser, { date: '2026-12-22T21:00:00', storage: { 'sat-app:plan': plan } });
      const size = await page.evaluate(() => Plan.info().size.total);
      check(size >= 4, 'plan set size computed', size);
      await page.click('[data-plan="start"]');
      const ids1 = await page.evaluate(() => currentSession.questions.map(q => q.id));
      check(ids1.length === size, "today's set has the planned size", [ids1.length, size]);
      // answer all
      for (let i = 0; i < ids1.length; i++) {
        await L.answerCurrent(page, i % 2 === 0);
        await page.click('#quiz-submit');
        if (i < ids1.length - 1) await page.click('#quiz-next'); else await page.click('#quiz-finish');
      }
      check(await L.visible(page, '#screen-results'), 'plan set finishes on results');
      const prog = await L.ls(page, 'sat-app:plan-progress');
      check(prog && prog.days['2026-12-22'] && prog.days['2026-12-22'].done === true, 'day marked done', prog && prog.days);
      await page.click('#screen-results [data-go="screen-home"]');
      check((await L.text(page, '#home-plan-card')).includes("Today's set is done"), 'home card shows done');
      await page.reload(); await L.waitReady(page);
      check((await L.text(page, '#home-plan-card')).includes("Today's set is done"), 'done persists after reload');
      const dayBefore = await page.evaluate(() => Plan.info().dayIdx);
      await ctx.close();

      // next day (same storage)
      const storage = await (async () => { return null; })();
      void storage;
      const { page: p2, ctx: c2 } = await L.openApp(browser, { date: '2026-12-23T07:00:00', storage: { 'sat-app:plan': plan, 'sat-app:plan-progress': prog } });
      const info2 = await p2.evaluate(() => Plan.info());
      check(info2.dayIdx === dayBefore + 1 && info2.left === 59, 'rollover: next day index and days left', info2);
      check((await L.text(p2, '#home-plan-card')).includes("Start today's set"), 'new day offers a fresh set');
      const ids2 = await p2.evaluate(() => Plan.dailySet().questions.map(q => q.id));
      check(ids2.join() !== ids1.join(), 'new day gets a different set');
      await c2.close();

      // test day and past
      const { page: p3, ctx: c3 } = await L.openApp(browser, { date: '2027-02-20T08:00:00', storage: { 'sat-app:plan': plan } });
      check((await L.text(p3, '.dawn-title')).replace(/\s+/g, ' ').includes('Test day is here'), 'test day card');
      await c3.close();
      const { page: p4, ctx: c4 } = await L.openApp(browser, { date: '2027-03-01T08:00:00', storage: { 'sat-app:plan': plan } });
      check((await L.text(p4, '.dawn-title')).replace(/\s+/g, ' ').includes('has passed'), 'test date passed card');
      await p4.click('[data-plan="edit"]');
      check(await L.visible(p4, '#screen-plan') && await p4.locator('details.plan-edit').getAttribute('open') !== null, 'Set a new date opens the editor');
      await p4.fill('#plan-date', '2027-05-01');
      await p4.locator('#plan-date').dispatchEvent('change');
      const np = await L.ls(p4, 'sat-app:plan');
      check(np.testDate === '2027-05-01' && np.startDate === '2027-03-01', 'new date starts a fresh plan', np);
      await p4.fill('#plan-date', '2031-01-01');
      await p4.locator('#plan-date').dispatchEvent('change');
      check((await L.ls(p4, 'sat-app:plan')).testDate === '2027-05-01', 'plan editor rejects a date more than 548 days out');
      await c4.close();
    }

    section('Streak: local calendar days');
    {
      // 9:30 pm in New York is already the next day in UTC.
      const { page: p5, ctx: c5 } = await L.openApp(browser, { storage: { ...L.SKIPPED_PLAN, 'sat-app:stats': { answered: 5, correct: 4, streak: 3, lastDay: '2027-02-09' } }, date: '2027-02-10T21:30:00' });
      await p5.evaluate(() => bumpStats(true));
      const st = await L.ls(p5, 'sat-app:stats');
      check(st.lastDay === '2027-02-10' && st.streak === 4, 'evening practice counts for the local day and extends the streak', st);
      await c5.close();
      const { page: p6, ctx: c6 } = await L.openApp(browser, { storage: { ...L.SKIPPED_PLAN, 'sat-app:stats': { answered: 5, correct: 4, streak: 6, lastDay: '2027-02-05' } }, date: '2027-02-10T10:00:00' });
      await p6.evaluate(() => refreshHome());
      check((await L.text(p6, '#streak-num')).trim() === '0', 'a streak with no practice yesterday or today shows 0, not the old number');
      await c6.close();
    }
  } finally {
    await browser.close();
    L.done();
  }
})();
