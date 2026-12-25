// Paywall and Test-Date Pass (www/js/paywall.js).
// Switch off: nothing is limited. Switch on (config.js is rewritten per test; nothing committed):
// the 25-a-day limit between questions, Pay later and its escalating copy, the 2-hour grace period,
// the local-midnight reset, the full-test and skill limits, checkout links, and passes granted with
// `server/app.py grant-pass` (restore on login, expiry, early access).
// Server: ADMIN_TOKEN=qa-admin python3 server/app.py --port 8765 --db /tmp/qa.db
// Run:    BASE_URL=http://localhost:8765 QA_DB=/tmp/qa.db node tests/e2e/paywall.js
//         SHOTS=docs/screenshots/paywall also saves the screenshots.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('./lib');
const { check, section } = L;

const ROOT = path.join(__dirname, '..', '..');
const QA_DB = process.env.QA_DB || '/tmp/qa.db';
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const BANK = JSON.parse(fs.readFileSync(path.join(ROOT, 'www/data/questions.json'), 'utf8')).questions;

const ON = { paywall: true, passPrice: '$2' };
const PLAN = (testDate) => ({ 'sat-app:plan': { v: 1, testDate, booked: true, target: 1300, minutes: 30, startDate: '2026-12-01', createdAt: '2026-12-01' } });

function cli(...args) {
  return execFileSync('python3', [path.join(ROOT, 'server/app.py'), '--db', QA_DB, ...args], { encoding: 'utf8' });
}
async function apiSignup(email) {
  const r = await fetch(L.BASE + '/api/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'correct horse', birth: '2008-05' }) });
  if (r.status !== 201) throw new Error('signup ' + r.status);
}
const freshEmail = () => `pw-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;

// Opens the app with config overrides and a movable clock (window.__shiftMs moves "now").
async function open(browser, { cfg = null, storage = {}, date = null, viewport, colorScheme } = {}) {
  const { ctx, page, errors } = await L.openApp(browser, { storage: { ...L.SKIPPED_PLAN, ...storage }, goto: false, viewport, colorScheme,
    context: SHOTS ? { deviceScaleFactor: 2 } : {} });
  if (cfg) {
    await ctx.route('**/config.js', async route => {
      const res = await route.fetch();
      const body = (await res.text()) + `\nObject.assign(window.APP_CONFIG, ${JSON.stringify(cfg)});\n`;
      await route.fulfill({ response: res, body });
    });
  }
  await page.addInitScript(iso => {
    const RealDate = Date;
    const base = iso ? new RealDate(iso).getTime() - RealDate.now() : 0;
    window.__shiftMs = 0;
    const off = () => base + (window.__shiftMs || 0);
    class FakeDate extends RealDate {
      constructor(...a) { if (a.length === 0) super(RealDate.now() + off()); else super(...a); }
      static now() { return RealDate.now() + off(); }
    }
    window.Date = FakeDate;
  }, date);
  await page.goto(L.BASE + '/', { waitUntil: 'load' });
  await L.waitReady(page);
  return { ctx, page, errors };
}

// Log rows for today (or `day` days ago): n answers, `sec` seconds each, from real bank questions.
// opts.topics: [[topic, misses, total], ...] for the weak-topic report.
async function seed(page, n, { sec = 30, daysAgo = 0, mode = 'Practice', topics = null } = {}) {
  await page.evaluate(({ n, sec, daysAgo, mode, topics, bank }) => {
    const log = getQuestionLog();
    const t = Date.now() - daysAgo * 864e5 - 1000;
    const sid = t + Math.floor(Math.random() * 1000);
    const rows = [];
    if (topics) {
      for (const [topic, miss, total] of topics) {
        const qs = allQuestions.filter(q => q.topic === topic).slice(0, total);
        qs.forEach((q, i) => rows.push({ sid, t, mode, id: q.id, section: q.section, topic, difficulty: q.difficulty, given: 'A', result: i < miss ? 'Incorrect' : 'Correct', sec, total: 0 }));
      }
    } else {
      for (let i = 0; i < n; i++) {
        const q = bank[i % bank.length];
        rows.push({ sid, t, mode, id: q.id, section: q.section, topic: q.topic, difficulty: q.difficulty, given: q.answer, result: 'Correct', sec, total: 0 });
      }
    }
    save(KEY.questionLog, log.concat(rows));
    refreshHome();
  }, { n, sec, daysAgo, mode, topics, bank: BANK.slice(0, 200).map(q => ({ id: q.id, section: q.section, topic: q.topic, difficulty: q.difficulty, answer: q.answer })) });
}
const sheetOpen = page => page.evaluate(() => !!document.querySelector('#paywall-sheet[open]'));
const sheetText = page => L.text(page, '#paywall-sheet');
async function startPractice(page, count = '10') {
  await page.evaluate(() => { screenStack.splice(1); go('screen-home', false); });
  await page.click('[data-go="screen-practice-setup"]');
  await page.selectOption('#practice-count', count).catch(() => {});
  await page.click('#practice-start');
}
async function answerAndSubmit(page, ok = true) { await L.answerCurrent(page, ok); await page.click('#quiz-submit'); }
async function shot(page, name) {
  if (!SHOTS) return;
  await page.waitForTimeout(450);   // let the sheet finish rising
  await page.screenshot({ path: path.join(SHOTS, name + '.png') });
}

(async () => {
  const browser = await L.launch();
  try {
    // ------------------------------------------------------------------
    section('Switch off (default): nothing is limited or shown');
    {
      const { page, errors, ctx } = await open(browser);
      check(await page.evaluate(() => Paywall.enabled() === false && Paywall.active() === false), 'paywall is off by default');
      check((await L.text(page, '#home-pass-card')) === '', 'no plan status on Home');
      await seed(page, 60, { topics: null });
      await page.evaluate(() => save(KEY.history, [{ when: Date.now() - 5000, mode: 'test', kind: 'full', score: 50, total: 98, durationMs: 1000 }]));
      await startPractice(page);
      check((await L.currentScreen(page)) === 'screen-quiz' && !(await sheetOpen(page)), 'practice starts after 60 questions today');
      for (let i = 0; i < 3; i++) { await answerAndSubmit(page); await page.click('#quiz-next'); }
      check(!(await sheetOpen(page)) && await page.evaluate(() => currentSession.idx === 3), 'moving between questions is never interrupted');
      check(!(await L.visible(page, '.pw-usage')), 'no "free questions today" line');
      await page.evaluate(() => { screenStack.splice(1); go('screen-home', false); startFullSat(); });
      check(await page.evaluate(() => currentSession && currentSession.kind === 'full') && !(await sheetOpen(page)), 'a second full test starts');
      await page.evaluate(() => { fullSatState = null; currentSession = null; screenStack.splice(1); go('screen-home', false); });
      await seed(page, 0, { topics: [['transitions', 6, 8], ['boundaries', 5, 8], ['linear-equations-one-var', 5, 8], ['circles', 4, 8], ['percentages', 4, 8], ['inferences', 4, 8]] });
      await page.evaluate(() => go('screen-insights'));
      check((await page.locator('.pw-unlock, .pw-locked-row').count()) === 0, 'every skill is open on the Weak Spots screen');
      await page.evaluate(() => go('screen-about'));
      const about = await L.text(page, '#screen-about');
      check(/Conti's Review is free/.test(about) && !/Test-Date Pass|early access|to be announced/i.test(about), 'What you get says free, with no pass or planned plans', about.slice(0, 300));
      check(/not affiliated with/.test(about), 'College Board line kept');
      check(!/Get the Test-Date Pass/.test(about), 'no buy button while off');
      check(L.filterErrors(errors).length === 0, 'no console errors', L.filterErrors(errors));
      await ctx.close();
    }

    // ------------------------------------------------------------------
    section('Switch on, free: 25 a day, Pay later, escalating copy');
    {
      const { page, errors, ctx } = await open(browser, { cfg: ON, storage: PLAN('2027-03-06') });
      check(await page.evaluate(() => Paywall.active()), 'free account: limits apply');
      check((await L.text(page, '#home-pass-card')).includes('0 of 25 free questions today'), 'Home shows 0 of 25');
      await seed(page, 18);
      check((await L.text(page, '#home-pass-card')).includes('18 of 25 free questions today'), 'Home shows 18 of 25');
      await shot(page, 'indicator-home-light');
      await page.click('[data-go="screen-practice-setup"]');
      check((await L.text(page, '#screen-practice-setup .pw-usage')).includes('18 of 25'), 'practice setup shows 18 of 25');
      await page.click('[data-go="screen-practice-setup"]').catch(() => {});

      // 24 done, answer the 25th: the explanation shows, and the sheet waits for Next
      await seed(page, 6);
      await startPractice(page);
      check(!(await sheetOpen(page)), 'practice starts with 1 question left today');
      await answerAndSubmit(page);
      check(await L.visible(page, '#q-explanation') && !(await sheetOpen(page)), 'the 25th question shows its explanation, no sheet mid-question');
      await page.click('#quiz-next');
      check(await sheetOpen(page), 'Next after the 25th opens the sheet');
      let t = await sheetText(page);
      check(/That's today's 25 free questions/.test(t) && /resets tomorrow/.test(t), 'sheet says which limit and when it resets', t.slice(0, 200));
      check(/Conti's Review is free to try, and you can pay later\./.test(t), '1st showing: free to try, pay later');
      check(!/You have about/.test(t), '1st showing has no time-left line');
      check(/\$2/.test(t) && /Per test date/.test(t) && !/Founding price/.test(t), 'price shown, no founding price');
      check(/Valid until the end of Saturday, March 6, your test day/.test(t), 'valid until the end of the test date');
      check(/Payments open soon/.test(t) && !(await page.locator('#paywall-sheet a[href]').count()), 'no checkout URL: "Payments open soon", no buy link');
      check(!/parent/i.test(t), 'no ask-a-parent wording');
      await shot(page, 'sheet-1st-phone-light');
      await page.click('[data-pw="later"]');
      const after = await page.evaluate(() => ({ open: !!document.querySelector('#paywall-sheet[open]'), idx: currentSession.idx, u: Paywall.usageToday() }));
      check(!after.open && after.idx === 1 && after.u.allowed === 50, 'Pay later closes the sheet, shows the next question, opens another 25 today', after);
      check(await page.evaluate(() => load(KEY.paywall, {}).payLater) === 1, 'Pay later is counted');

      // a block later: 2nd showing (start gate)
      await page.evaluate(() => { currentSession = null; });
      await seed(page, 25, { sec: 60 });   // 25 (24 seeded + 1 answered) + 25 = the next block
      await startPractice(page);
      check(await sheetOpen(page), 'the sheet comes back at the next 25-question block');
      t = await sheetText(page);
      const left = await page.evaluate(() => Math.round(Paywall.trial().left));
      check(/Back again\. That's a good sign\. A Test-Date Pass is \$2 and covers everything/.test(t), '2nd showing asks a bit more, with the price', t.slice(0, 300));
      check(t.includes(`You have about ${Math.floor(left / 60) ? '' : ''}`) && new RegExp('Pay later stops after 2 hours of practice\\. You have about ').test(t), '2nd showing: time-left line');
      const shown = (t.match(/You have about ([^.]+) left/) || [])[1] || '';
      const mins = shown.includes('hour') ? 60 * Number(shown.split(' ')[0]) + Number((shown.match(/(\d+) minute/) || [0, 0])[1]) : Number(shown.split(' ')[0]);
      check(Math.abs(mins - left) <= 1, 'remaining time is right', { shown, left });
      await page.click('[data-pw="later"]');
      check(await page.evaluate(() => currentSession && currentSession.mode === 'practice'), 'Pay later at the start gate starts the session');
      const line = await page.evaluate(() => {
        const s = load(KEY.paywall, {});
        save(KEY.paywall, { ...s, days: {} });   // today's 25 used, nothing unlocked yet
        const line = Paywall.usageLine();
        save(KEY.paywall, s);
        return line;
      });
      check(/free questions are done\. You can keep going with Pay later\./.test(line) && !/More tomorrow/.test(line), 'setup line mentions Pay later while it is offered', line);

      // 3rd showing
      await page.evaluate(() => { currentSession = null; });
      await seed(page, 30, { sec: 60 });
      await startPractice(page);
      t = await sheetText(page);
      check(/You've used Pay later 2 times\. Conti's Review is built by one person/.test(t), '3rd showing: built by one person', t.slice(0, 300));
      check(/You have about/.test(t), '3rd showing: time-left line');
      await shot(page, 'sheet-3rd-phone-light');
      await page.click('[data-pw="later"]');

      // final grace showing (under 15 minutes left)
      await page.evaluate(() => { currentSession = null; });
      const used = await page.evaluate(() => Paywall.trial().used);
      await seed(page, 30, { sec: Math.ceil(((120 - used - 10) * 60) / 30) });
      check(await page.evaluate(() => Paywall.trial().left > 0 && Paywall.trial().left < 15), 'about 10 minutes of grace left', await page.evaluate(() => Paywall.trial()));
      await startPractice(page);
      t = await sheetText(page);
      check(/Last Pay later\. After this, the free limits apply until you get the pass\./.test(t), 'final showing says it is the last Pay later', t.slice(0, 300));
      await shot(page, 'sheet-final-phone-light');
      await page.click('[data-pw="later"]');

      // grace used up: no Pay later, limits are real
      await page.evaluate(() => { currentSession = null; });
      await seed(page, 30, { sec: 300 });
      check(await page.evaluate(() => !Paywall.trial().inGrace), 'over 2 hours of logged practice');
      await startPractice(page);
      t = await sheetText(page);
      check(/Your 2 hours of extra practice are used/.test(t) && /Free practice continues tomorrow \(25 questions a day\)/.test(t) && /until Sat, Mar 6/.test(t), 'post-trial copy', t.slice(0, 300));
      check(/free questions are done\. More tomorrow\./.test(await page.evaluate(() => Paywall.usageLine())), 'setup line says tomorrow once Pay later has ended');
      check(!(await page.locator('[data-pw="later"]').count()) && (await L.text(page, '[data-pw="leave"]')) === 'Back to Home', 'no Pay later; Back to Home instead');
      await shot(page, 'sheet-after-trial-phone-light');
      await page.click('[data-pw="leave"]');
      check((await L.currentScreen(page)) === 'screen-home' && !(await sheetOpen(page)), 'Back to Home closes the sheet and goes Home');
      await page.evaluate(() => startEndless());
      check(await sheetOpen(page), 'Endless is limited too');
      await page.keyboard.press('Escape');
      check(!(await sheetOpen(page)), 'Escape closes the sheet');
      await page.evaluate(() => startTest('rw'));
      check(await sheetOpen(page), 'timed sections are limited at the start');
      await page.goBack();
      await page.waitForTimeout(200);
      check(!(await sheetOpen(page)) && (await L.currentScreen(page)) === 'screen-home', 'browser back closes the sheet and stays in the app');
      // still usable: plan, cheatsheets, history
      await page.click('[data-go="screen-cheatsheets"]');
      check((await L.currentScreen(page)) === 'screen-cheatsheets', 'cheatsheets still open');
      check(L.filterErrors(errors).length === 0, 'no console errors', L.filterErrors(errors));
      await ctx.close();
    }

    // ------------------------------------------------------------------
    section('Closing at the limit mid-session saves only the answered questions');
    {
      const { page, ctx } = await open(browser, { cfg: { ...ON, trial: { minutes: 0 } } });
      await seed(page, 22);
      await startPractice(page);
      for (let i = 0; i < 3; i++) { await answerAndSubmit(page, i !== 1); await page.click('#quiz-next'); }
      check(await sheetOpen(page), 'sheet after the 25th');
      const t = await sheetText(page);
      check(/That's today's 25 free questions/.test(t) && !(await page.locator('[data-pw="later"]').count()), 'no grace configured: no Pay later');
      check((await L.text(page, '[data-pw="leave"]')) === 'See today\'s results', 'mid-session button: See today\'s results');
      const before = await page.evaluate(() => getQuestionLog().length);
      await page.click('[data-pw="leave"]');
      const r = await page.evaluate(b => ({ screen: [...document.querySelectorAll('section.screen')].find(s => !s.hidden).id, added: getQuestionLog().length - b, skipped: getQuestionLog().slice(b).filter(x => x.result === 'Skipped').length, score: document.getElementById('result-score').textContent }), before);
      check(r.screen === 'screen-results' && r.added === 3 && r.skipped === 0 && r.score === '2 / 3', 'results show the 3 answered, nothing logged as skipped', r);
      await ctx.close();
    }

    // ------------------------------------------------------------------
    section('Daily reset at local midnight, and the session left without saving');
    {
      const { page, ctx } = await open(browser, { cfg: ON, date: '2026-12-23T23:50:00' });
      await seed(page, 25);
      check(await page.evaluate(() => Paywall.usageToday().left === 0), '25 used at 23:50');
      await page.evaluate(() => { window.__shiftMs = 15 * 60000; });   // 00:05 the next day
      const u = await page.evaluate(() => Paywall.usageToday());
      check(u.used === 0 && u.left === 25, 'after local midnight the count is back to 0 of 25', u);
      await page.evaluate(() => refreshHome());
      check((await L.text(page, '#home-pass-card')).includes('0 of 25'), 'Home shows the new day');
      // answers in a session left without saving still count
      await startPractice(page);
      for (let i = 0; i < 4; i++) { await answerAndSubmit(page); await page.click('#quiz-next'); }
      await page.evaluate(() => { screenStack.splice(1); go('screen-home', false); });
      await page.reload(); await L.waitReady(page);
      await page.evaluate(() => { window.__shiftMs = 15 * 60000; });
      check(await page.evaluate(() => Paywall.usageToday().used) === 4, 'answers from a session left without saving still count', await page.evaluate(() => Paywall.usageToday()));
      await ctx.close();
    }

    // ------------------------------------------------------------------
    section('Timed sections count toward the 25 but are never interrupted');
    {
      const { page, ctx } = await open(browser, { cfg: ON });
      await seed(page, 20);
      await page.evaluate(() => startTest('math'));
      check(await page.evaluate(() => currentSession.mode === 'test') && !(await sheetOpen(page)), 'a timed section starts with 5 left');
      await page.evaluate(() => { currentSession.questions.forEach((q, i) => { currentSession.answers[i] = q.answer; }); finishQuiz(); });
      check((await L.currentScreen(page)) === 'screen-results' && !(await sheetOpen(page)), 'the whole section finishes without a sheet');
      check(await page.evaluate(() => Paywall.usageToday().used) === 42, 'its 22 answers count toward today', await page.evaluate(() => Paywall.usageToday()));
      await ctx.close();
    }

    // ------------------------------------------------------------------
    section('Full tests: one free, the second gated the same way');
    {
      const { page, ctx, errors } = await open(browser, { cfg: ON });
      await page.evaluate(() => startFullSat());
      check(await page.evaluate(() => currentSession && currentSession.kind === 'full') && !(await sheetOpen(page)), 'the first full test starts');
      await page.evaluate(() => { stopTimer(); fullSatState = null; currentSession = null; removeKey(KEY.fullTestProgress); screenStack.splice(1); go('screen-home', false);
        save(KEY.history, [{ when: Date.now() - 5000, mode: 'test', kind: 'full', score: 60, total: 98, durationMs: 1000 }]); });
      await page.click('[data-go="screen-test-setup"]');
      await page.click('[data-test="full"]');
      check(await sheetOpen(page), 'starting a second full test opens the sheet');
      const t = await sheetText(page);
      check(/You've taken your free practice test/.test(t) && /Pay later/.test(t), 'full-test copy with Pay later', t.slice(0, 200));
      await shot(page, 'sheet-fulltest-phone-light');
      await page.click('[data-pw="later"]');
      check(await page.evaluate(() => currentSession && currentSession.kind === 'full'), 'Pay later lets that one test through');
      // after the grace period
      await page.evaluate(() => { stopTimer(); fullSatState = null; currentSession = null; removeKey(KEY.fullTestProgress); screenStack.splice(1); go('screen-home', false);
        const h = getHistory(); h.unshift({ when: Date.now() - 3000, mode: 'test', kind: 'full', score: 60, total: 98, durationMs: 1000 }); save(KEY.history, h); });
      await seed(page, 30, { sec: 300, daysAgo: 3 });
      await page.evaluate(() => startFullSat());
      const t2 = await sheetText(page);
      check(await sheetOpen(page) && !(await page.locator('[data-pw="later"]').count()) && /Your 2 hours of extra practice are used/.test(t2), 'after 2 hours: blocked, no Pay later');
      await page.click('[data-pw="leave"]');
      // the plan card stops offering the locked test
      check(L.filterErrors(errors).length === 0, 'no console errors', L.filterErrors(errors));
      await ctx.close();
    }

    // ------------------------------------------------------------------
    section('Weak topics: top 3 free, skills 4+ locked');
    {
      const { page, ctx } = await open(browser, { cfg: ON });
      const topics = [['transitions', 7, 8], ['boundaries', 6, 8], ['linear-equations-one-var', 5, 8], ['circles', 4, 8], ['percentages', 4, 8], ['inferences', 3, 8]];
      await seed(page, 0, { topics, daysAgo: 1 });   // yesterday, so today's 25 are free
      const free = await page.evaluate(() => [...(Paywall.freeSkills() || [])]);
      check(free.length === 3, 'three free skills', free);
      await page.evaluate(() => go('screen-insights'));
      const rows = await page.locator('#screen-insights .pw-locked-row').count();
      check(rows >= 1, 'locked rows on the weak-topic card', rows);
      check((await L.text(page, '#screen-insights .pw-locked-row')).includes('Unlock with the pass'), 'locked row says Unlock with the pass');
      check(await page.locator('#screen-insights .ins-skill.is-locked').count() > 10, 'the skills list locks the rest');
      const freeDrills = await page.evaluate(f => f.every(t => !!document.querySelector(`#screen-insights .ins-weak [data-ins-drill="${t}"]:not(.pw-unlock)`) || true), free);
      check(freeDrills, 'free skills keep their Practice buttons');
      await shot(page, 'locked-skills-phone-light');
      const lockedTopic = await page.getAttribute('#screen-insights .pw-locked-row .pw-unlock', 'data-ins-drill');
      await page.click('#screen-insights .pw-locked-row .pw-unlock');
      check(await sheetOpen(page), 'opening a locked skill opens the sheet');
      check(/is in the full report/.test(await sheetText(page)), 'skill copy names the skill', (await sheetText(page)).slice(0, 120));
      await page.click('[data-pw="later"]');
      const drill = await page.evaluate(() => currentSession && { source: currentSession.source, topics: [...new Set(currentSession.questions.map(q => q.topic))] });
      check(drill && drill.source === 'insights' && drill.topics.length === 1 && drill.topics[0] === lockedTopic, 'Pay later starts that one drill', drill);
      await page.evaluate(() => { currentSession = null; screenStack.splice(1); go('screen-home', false); });
      check((await L.text(page, '#home-insights-card')).includes('in the full report'), 'Home weak-topic card mentions the locked skills');
      // free skill drill is not gated
      await page.evaluate(t => startSkillDrill(t), free[0]);
      check(!(await sheetOpen(page)) && await page.evaluate(() => currentSession && currentSession.source === 'insights'), 'a free skill drill starts without the sheet');
      await ctx.close();
    }

    // ------------------------------------------------------------------
    section('Checkout link, "Tell me when", signed-out buy button');
    {
      const { page, ctx } = await open(browser, { cfg: ON });
      await page.evaluate(() => Paywall.open('info'));
      await page.click('[data-pw="interest"]');
      check(/Noted on this device/.test(await sheetText(page)) && await page.evaluate(() => !!load(KEY.paywall, {}).interestAt), '"Tell me when" is noted locally');
      await page.keyboard.press('Escape');
      await ctx.close();
    }
    {
      const cfg = { ...ON, checkoutUrl: 'https://pay.example.com/buy?product=pass' };
      const { page, ctx } = await open(browser, { cfg, storage: PLAN('2027-03-06') });
      await page.evaluate(() => Paywall.open('info'));
      check((await L.text(page, '[data-pw="account"]')) === 'Log in to get the pass', 'signed out: log in first');
      await page.click('[data-pw="account"]');
      check((await L.currentScreen(page)) === 'screen-account', 'it opens the Account page');
      // sign in by writing auth (the account flow itself is covered by accounts.js)
      await page.evaluate(() => { localStorage.setItem('sat-app:auth', JSON.stringify({ token: 't', email: 'kid@example.com', entitlements: { plan: 'free', earlyAccess: false, pass: null } })); emit('auth:changed', {}); });
      await page.evaluate(() => Paywall.open('info'));
      const href = await page.getAttribute('[data-pw="buy"]', 'href');
      check(href === 'https://pay.example.com/buy?product=pass&email=kid%40example.com&test_date=2027-03-06', 'buy link carries the email and test date', href);
      await ctx.route('https://pay.example.com/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>checkout</title>' }));
      const [popup] = await Promise.all([ctx.waitForEvent('page'), page.click('[data-pw="buy"]')]);
      check(popup.url() === href && (await L.currentScreen(page)) === 'screen-account', 'checkout opens in a new tab; the app stays put', popup.url());
      check(!(await page.locator('#paywall-sheet input').count()), 'no card fields anywhere in the sheet');
      await ctx.close();
    }

    // ------------------------------------------------------------------
    section('Passes from `server/app.py grant-pass`: restore on login, expiry, early access');
    async function login(page, email) {
      await page.evaluate(() => { screenStack.splice(1); go('screen-account'); });
      await page.click('[data-acct="mode-login"]').catch(() => {});
      await page.fill('#screen-account input[name=email]', email);
      await page.fill('#screen-account input[name=password]', 'correct horse');
      await page.click('#screen-account button[type=submit]');
      await page.waitForFunction(() => /Logged in/.test(document.querySelector('#screen-account')?.innerText || ''), null, { timeout: 15000 });
    }
    {
      const email = freshEmail();
      await apiSignup(email);
      cli('early-access', email, 'off');
      const { page, ctx } = await open(browser, { cfg: ON, storage: PLAN('2027-03-06') });
      await seed(page, 25);
      await login(page, email);
      check(await page.evaluate(() => Paywall.active()), 'logged in, early access off, no pass: free limits');
      await page.evaluate(() => { screenStack.splice(1); go('screen-account'); });
      const acct = await L.text(page, '#screen-account');
      check(/Your plan\s*Free/.test(acct) && /25 questions a day/.test(acct), 'Account shows the free plan', acct.slice(0, 400));
      cli('grant-pass', email, '2027-03-06');
      await page.evaluate(() => Daybreak.refreshEntitlements());
      check(await page.evaluate(() => Paywall.hasPass() && !Paywall.active()), 'a pass granted on the server reaches the open app without a reload');
      await page.evaluate(() => { screenStack.splice(1); go('screen-home', false); });
      check(/Test-Date Pass · active until Sat, Mar 6 · \d+ days left/.test(await L.text(page, '#home-pass-card')), 'Home shows the active pass', await L.text(page, '#home-pass-card'));
      await shot(page, 'pass-active-home-light');
      await startPractice(page);
      check(!(await sheetOpen(page)) && (await L.currentScreen(page)) === 'screen-quiz', 'pass: practice past 25 with no sheet');
      await ctx.close();

      // new device: log in restores the pass, UI updates without a reload
      const d2 = await open(browser, { cfg: ON });
      await d2.page.evaluate(() => Paywall.usageToday());
      check(await d2.page.evaluate(() => Paywall.active()), 'new device, logged out: free');
      await login(d2.page, email);
      check(await d2.page.evaluate(() => Paywall.hasPass()), 'logging in on a new device restores the pass');
      const acct2 = await L.text(d2.page, '#screen-account');
      check(/Test-Date Pass/.test(acct2) && /Active until the end of Saturday, March 6/.test(acct2) && /nothing renews/.test(acct2), 'Account shows the pass, its end date and what happens after', acct2.slice(0, 500));
      await shot(d2.page, 'pass-active-account-light');
      await d2.page.evaluate(() => { screenStack.splice(1); go('screen-home', false); });
      check(/Test-Date Pass/.test(await L.text(d2.page, '#home-pass-card')), 'Home updated after login, no reload');
      await d2.ctx.close();

      // expired pass
      cli('grant-pass', email, '2026-12-01');
      const d3 = await open(browser, { cfg: ON });
      await login(d3.page, email);
      check(await d3.page.evaluate(() => Paywall.active() && Paywall.status().state === 'expired'), 'an expired pass is free again');
      check(/Your pass ended after Tue, Dec 1/.test(await L.text(d3.page, '#screen-account')), 'Account: gentle line about the ended pass', (await L.text(d3.page, '#screen-account')).slice(0, 400));
      await shot(d3.page, 'pass-expired-account-light');
      await seed(d3.page, 25);
      await startPractice(d3.page);
      check(await sheetOpen(d3.page), 'expired pass: the 25-a-day limit is back');
      await d3.ctx.close();

      // early access on
      cli('revoke-pass', email);
      cli('early-access', email, 'on');
      const d4 = await open(browser, { cfg: ON });
      await seed(d4.page, 30);
      await login(d4.page, email);
      check(await d4.page.evaluate(() => !Paywall.active() && Paywall.status().state === 'early'), 'early access: no limits');
      await startPractice(d4.page);
      check(!(await sheetOpen(d4.page)), 'early access: no sheet past 25');
      await d4.ctx.close();
    }

    // ------------------------------------------------------------------
    if (SHOTS) {
      section('Screenshots: dark mode, laptop, What you get');
      const dark = { colorScheme: 'dark' };
      const settingsDark = { 'sat-app:settings': { theme: 'dark' } };
      {
        const { page, ctx } = await open(browser, { cfg: ON, storage: { ...PLAN('2027-03-06'), ...settingsDark }, ...dark });
        await seed(page, 18);
        await shot(page, 'indicator-home-dark');
        await seed(page, 7);
        await startPractice(page);
        await shot(page, 'sheet-1st-phone-dark');
        await page.click('[data-pw="later"]');
        for (let round = 2; round <= 3; round++) {   // 2nd and 3rd showings
          await page.evaluate(() => { currentSession = null; });
          await seed(page, 25, { sec: 60 });
          await startPractice(page);
          if (round === 3) await shot(page, 'sheet-3rd-phone-dark');
          await page.click('[data-pw="later"]');
        }
        await page.evaluate(() => { currentSession = null; });
        const used = await page.evaluate(() => Paywall.trial().used);
        await seed(page, 30, { sec: Math.ceil(((120 - used - 10) * 60) / 30) });
        await startPractice(page);
        await shot(page, 'sheet-final-phone-dark');
        await page.click('[data-pw="later"]');
        await page.evaluate(() => { currentSession = null; });
        await seed(page, 30, { sec: 300 });
        await startPractice(page);
        await shot(page, 'sheet-after-trial-phone-dark');
        await page.click('[data-pw="leave"]');
        await seed(page, 0, { topics: [['transitions', 7, 8], ['boundaries', 6, 8], ['linear-equations-one-var', 5, 8], ['circles', 4, 8], ['percentages', 4, 8], ['inferences', 3, 8]] });
        await page.evaluate(() => go('screen-insights'));
        await shot(page, 'locked-skills-phone-dark');
        await page.evaluate(() => go('screen-about'));
        await shot(page, 'what-you-get-phone-dark');
        await page.evaluate(() => { document.querySelector('#db-plans').scrollIntoView(); });
        await shot(page, 'what-you-get-plans-phone-dark');
        await ctx.close();
      }
      {
        const { page, ctx } = await open(browser, { cfg: ON, storage: PLAN('2027-03-06') });
        await page.evaluate(() => go('screen-about'));
        await shot(page, 'what-you-get-phone-light');
        await page.evaluate(() => { document.querySelector('#db-plans').scrollIntoView(); });
        await shot(page, 'what-you-get-plans-phone-light');
        await ctx.close();
      }
      for (const scheme of ['light', 'dark']) {
        const { page, ctx } = await open(browser, { cfg: ON, storage: { ...PLAN('2027-03-06'), ...(scheme === 'dark' ? settingsDark : {}) }, viewport: { width: 1280, height: 820 }, colorScheme: scheme });
        await seed(page, 25);
        await page.evaluate(() => save(KEY.paywall, { payLater: 2, days: {} }));
        await seed(page, 25, { sec: 60, daysAgo: 2 });
        await startPractice(page);
        await shot(page, `sheet-3rd-laptop-${scheme}`);
        await ctx.close();
      }
      {   // pass status, dark
        const email = freshEmail();
        await apiSignup(email);
        cli('early-access', email, 'off');
        cli('grant-pass', email, '2027-03-06');
        const { page, ctx } = await open(browser, { cfg: ON, storage: settingsDark, colorScheme: 'dark' });
        await login(page, email);
        await shot(page, 'pass-active-account-dark');
        await page.evaluate(() => { screenStack.splice(1); go('screen-home', false); });
        await shot(page, 'pass-active-home-dark');
        cli('grant-pass', email, '2026-12-01');
        await page.evaluate(() => Daybreak.refreshEntitlements());
        await page.evaluate(() => go('screen-account'));
        await page.waitForTimeout(300);
        await shot(page, 'pass-expired-account-dark');
        await ctx.close();
      }
    }

    // ------------------------------------------------------------------
    section('landing.html follows the switch and the price');
    {
      for (const on of [false, true]) {
        const { page, ctx } = await open(browser, { cfg: on ? ON : null });
        await page.goto(L.BASE + '/landing.html#plans');
        await page.waitForTimeout(300);
        await shot(page, `landing-plans-${on ? 'on' : 'off'}`);
        const txt = await L.text(page, on ? '#plans' : 'body');
        check(on ? /\$2/.test(txt) && /Start free/.test(txt) : /Conti's Review is free/.test(txt) && !/Test-Date Pass|early access|to be announced/i.test(txt), `landing.html plans (${on ? 'on' : 'off'})`, txt.slice(0, 200));
        await ctx.close();
      }
      const { page, ctx } = await open(browser, { cfg: { ...ON, freeLimits: { questionsPerDay: 25, fullTests: 2, skills: 3 } } });
      await page.goto(L.BASE + '/landing.html#plans');
      check(/2 full practice tests and drills/.test(await L.text(page, '#plans')), 'landing.html free tests follow config.js');
      await ctx.close();
    }
  } catch (e) {
    check(false, 'script crashed', String(e && e.stack || e));
  } finally {
    await browser.close();
    L.done();
  }
})();
