// Robustness: storage full or throwing, storage blocked, corrupt values, 20,000 log rows,
// and the question bank on a throttled "Fast 3G" connection.
// Server: ADMIN_TOKEN=qa-admin python3 server/app.py --port 8765 --db /tmp/qa.db
// Run:    BASE_URL=http://localhost:8765 node tests/e2e/robustness.js   (SKIP_3G=1 skips the ~1 min 3G run)
'use strict';
const L = require('./lib');
const { check, section } = L;

async function finishTwoQuestionSet(page) {
  return page.evaluate(() => {
    try {
      startQuestionSet(allQuestions.filter(q => !isFreeResponse(q)).slice(0, 2));
      currentSession.answers = currentSession.questions.map(q => q.answer);
      finishQuiz();
      return { screen: screenStack[screenStack.length - 1] };
    } catch (e) { return { error: String(e) }; }
  });
}

(async () => {
  const browser = await L.launch();
  try {
    section('Storage full (setItem throws QuotaExceededError)');
    {
      const { page, ctx, errors } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      await page.evaluate(() => {
        const real = Storage.prototype.setItem;
        window.__fill = true;
        Storage.prototype.setItem = function (k, v) {
          if (window.__fill && String(k).startsWith('sat-app:') && String(v).length > 60) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
          return real.call(this, k, v);
        };
      });
      const r = await finishTwoQuestionSet(page);
      check(!r.error && r.screen === 'screen-results', 'finishing a session with full storage still shows results', r);
      check(await page.locator('#app-toast.show').isVisible(), 'the student is told progress could not be saved');
      // answering in practice (stats, mastered) must not break the quiz either
      const r2 = await page.evaluate(() => {
        try {
          startQuestionSet(allQuestions.filter(q => !isFreeResponse(q)).slice(10, 12));
          currentSession.answers[0] = currentSession.questions[0].answer; submitAnswer();
          return { explained: !document.getElementById('q-explanation').hidden };
        } catch (e) { return { error: String(e) }; }
      });
      check(r2.explained, 'submitting an answer with full storage still shows the explanation', r2);
      check(!errors.some(e => e.startsWith('pageerror')), 'no uncaught errors with full storage', errors.filter(e => e.startsWith('pageerror')));
      await ctx.close();
    }

    section('Storage really full (browser quota) with a long question log');
    {
      const { page, ctx, errors } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      const info = await page.evaluate(() => {
        const rows = [];
        for (let i = 0; i < 15000; i++) { const q = allQuestions[i % allQuestions.length]; rows.push({ sid: i, t: i, mode: 'Practice', id: q.id, section: q.section, topic: q.topic, difficulty: q.difficulty, given: 'A', result: 'Correct', sec: 30, total: 300 }); }
        localStorage.setItem('sat-app:question-log', JSON.stringify(rows));
        // fill what's left with a non-app key
        let chunk = 'x'.repeat(256 * 1024), n = 0;
        while (chunk.length > 16) { try { localStorage.setItem('qa-filler-' + n, chunk); n++; } catch { chunk = chunk.slice(chunk.length / 2); } }
        return { logRows: rows.length };
      });
      const r = await finishTwoQuestionSet(page);
      const after = await page.evaluate(() => ({ log: getQuestionLog().length, hist: getHistory().length }));
      check(!r.error && r.screen === 'screen-results', 'browser quota hit: results still shown', r);
      check(after.hist === 1 && after.log < info.logRows + 2 && after.log > 1000, 'oldest log rows trimmed so the new session is saved', after);
      check(!errors.some(e => e.startsWith('pageerror')), 'no uncaught errors at the real quota', errors.filter(e => e.startsWith('pageerror')));
      await page.evaluate(() => { for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k && k.startsWith('qa-filler')) localStorage.removeItem(k); } });
      await ctx.close();
    }

    section('Storage blocked entirely (localStorage access throws)');
    {
      const { page, ctx, errors } = await L.openApp(browser, {
        init: () => { Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('The operation is insecure.', 'SecurityError'); } }); },
        goto: false,
      });
      await page.goto(L.BASE + '/');
      const ready = await page.waitForFunction(() => typeof allQuestions !== 'undefined' && allQuestions.length > 1000, null, { timeout: 20000 }).then(() => true).catch(() => false);
      check(ready, 'app loads the bank with storage blocked');
      const r = ready ? await finishTwoQuestionSet(page) : { error: 'not loaded' };
      check(!r.error && r.screen === 'screen-results', 'a practice set still works with storage blocked', r);
      check(!errors.some(e => e.startsWith('pageerror')), 'no uncaught errors with storage blocked', errors.filter(e => e.startsWith('pageerror')).slice(0, 5));
      await ctx.close();
    }

    section('Corrupt stored values');
    {
      const garbage = ['{not json', '"a string"', '123', 'null', '[1,2,3]', '{"a":1}', 'true'];
      const keys = ['sat-app:stats', 'sat-app:history', 'sat-app:settings', 'sat-app:lastOpen', 'sat-app:imported', 'sat-app:seen', 'sat-app:mastered',
        'sat-app:deleted', 'sat-app:question-log', 'sat-app:full-tests', 'sat-app:full-test-progress', 'sat-app:plan', 'sat-app:plan-progress', 'sat-app:sync-stamps', 'sat-app:sync-meta', 'sat-app:report-queue', 'sat-app:auth'];
      const bad = [];
      for (const g of garbage) {
        const storage = Object.fromEntries(keys.map(k => [k, g]));
        const { page, ctx, errors } = await L.openApp(browser, { storage, goto: false });
        await page.goto(L.BASE + '/');
        const ok = await page.waitForFunction(() => typeof allQuestions !== 'undefined' && allQuestions.length > 1000, null, { timeout: 20000 }).then(() => true).catch(() => false);
        let flows = { error: 'not loaded' };
        if (ok) {
          flows = await page.evaluate(async () => {
            const out = {};
            for (const id of ['screen-home', 'screen-history', 'screen-insights', 'screen-plan', 'screen-test-setup', 'screen-settings', 'screen-account']) {
              try { if (id === 'screen-history') renderHistory(); go(id); out[id] = 'ok'; } catch (e) { out[id] = String(e); }
            }
            try { startQuestionSet(allQuestions.slice(0, 2)); currentSession.answers = currentSession.questions.map(q => q.answer); finishQuiz(); out.practice = screenStack[screenStack.length - 1]; } catch (e) { out.practice = String(e); }
            return out;
          });
        }
        const pageErrors = errors.filter(e => e.startsWith('pageerror') || e.startsWith('console: [hook'));
        const broken = !ok || Object.values(flows).some(v => v !== 'ok' && v !== 'screen-results') || pageErrors.length;
        if (broken) bad.push({ value: g, loaded: ok, flows, pageErrors: pageErrors.slice(0, 3) });
        await ctx.close();
      }
      check(bad.length === 0, 'app survives every key set to garbage (' + garbage.join(' | ') + ')', bad);
    }

    section('Long history: 20,000 question-log rows');
    {
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      await page.evaluate(() => {
        const rows = [], hist = [];
        const now = Date.now();
        for (let i = 0; i < 20000; i++) {
          const q = allQuestions[(i * 7) % allQuestions.length];
          const sid = now - Math.floor(i / 20) * 3600000;
          rows.push({ sid, t: sid, mode: i % 3 ? 'Practice' : 'Test_full', id: q.id, section: q.section, topic: q.topic, difficulty: q.difficulty, given: 'A', result: i % 4 ? 'Correct' : 'Incorrect', sec: 60, total: 1200 });
        }
        for (let s = 0; s < 50; s++) hist.push({ when: now - s * 3600000, mode: 'practice', score: 15, total: 20, durationMs: 1200000 });
        localStorage.setItem('sat-app:question-log', JSON.stringify(rows.reverse()));
        localStorage.setItem('sat-app:history', JSON.stringify(hist));
        localStorage.setItem('sat-app:seen', JSON.stringify(allQuestions.map(q => q.id)));
        localStorage.setItem('sat-app:plan', JSON.stringify({ v: 1, testDate: '2027-03-13', booked: true, target: 1300, minutes: 30, startDate: '2026-11-01', createdAt: '2026-11-01' }));
      });
      const bytes = await page.evaluate(() => localStorage.getItem('sat-app:question-log').length);
      const t0 = Date.now();
      await page.reload(); await L.waitReady(page);
      await page.waitForSelector('.dawn-title');
      const loadMs = Date.now() - t0;
      const timings = await page.evaluate(() => {
        const time = f => { const s = performance.now(); f(); return Math.round(performance.now() - s); };
        return {
          refreshHome: time(() => refreshHome()),
          insights: time(() => go('screen-insights')),
          plan: time(() => go('screen-plan')),
          history: time(() => { renderHistory(); go('screen-history'); }),
          finishSession: time(() => { startQuestionSet(allQuestions.slice(0, 5)); currentSession.answers = currentSession.questions.map(q => q.answer); finishQuiz(); }),
        };
      });
      console.log(`  info log size ${(bytes / 1e6).toFixed(2)} MB; reload to Home ${loadMs} ms; ` + JSON.stringify(timings));
      check(loadMs < 4000, 'reload with 20,000 rows reaches Home in under 4 s', loadMs);
      check(Object.values(timings).every(t => t < 1000), 'each screen renders in under 1 s with 20,000 rows', timings);
      check((await L.ls(page, 'sat-app:question-log')).length === 20000, 'log stays capped at 20,000 rows');
      await ctx.close();
    }

    if (!process.env.SKIP_3G) {
      section('Question bank on "Fast 3G" (CDP throttling)');
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN, goto: false });
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Network.enable');
      // DevTools "Fast 3G": 562.5 ms RTT, ~1.44 Mbit/s down, ~675 kbit/s up
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 562.5, downloadThroughput: 1.44 * 1024 * 1024 / 8 * 0.9, uploadThroughput: 675 * 1024 / 8 * 0.9 });
      const t0 = Date.now();
      await page.goto(L.BASE + '/', { waitUntil: 'domcontentloaded', timeout: 120000 });
      const domMs = Date.now() - t0;
      await page.waitForSelector('#screen-home:not([hidden]) .dawn', { timeout: 120000 });
      const homeMs = Date.now() - t0;
      // what a student sees while the bank downloads
      const early = await page.evaluate(() => ({ loaded: allQuestions.length, unseenLabel: document.getElementById('unseen-count-label').textContent }));
      await L.waitReady(page).catch(() => {});
      const bankMs = Date.now() - t0;
      const size = await page.evaluate(() => performance.getEntriesByType('resource').filter(e => e.name.includes('questions.json')).map(e => e.encodedBodySize)[0]);
      console.log(`  info Fast 3G: DOM ready ${domMs} ms, Home drawn ${homeMs} ms, bank ready ${bankMs} ms, bank transfer ${(size / 1e6).toFixed(2)} MB; while loading: ${JSON.stringify(early)}`);
      check(homeMs < 8000, 'Home is drawn within 8 s on Fast 3G', homeMs);
      check(bankMs < 120000, 'bank finishes loading on Fast 3G', bankMs);
      await ctx.close();
    }
  } finally {
    await browser.close();
    L.done();
  }
})();
