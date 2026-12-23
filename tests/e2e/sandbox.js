// The app inside a sandboxed iframe, like a private preview link: no allow-modals (alert/confirm
// are refused), no service worker, no /api. Variant A keeps the origin (allow-same-origin);
// variant B is an opaque origin, where localStorage throws.
// Server: ADMIN_TOKEN=qa-admin python3 server/app.py --port 8765 --db /tmp/qa.db
// Run:    BASE_URL=http://localhost:8765 node tests/e2e/sandbox.js
'use strict';
const L = require('./lib');
const { check, section } = L;

async function openSandboxed(browser, sandbox) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });   // the sandbox itself rules out a service worker
  await ctx.addInitScript(L.sameOriginApi);
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', m => logs.push(m.type() + ': ' + m.text()));
  page.on('pageerror', e => logs.push('pageerror: ' + e.message));
  await ctx.route(L.BASE + '/__host', r => r.fulfill({ contentType: 'text/html',
    body: `<!doctype html><body style="margin:0"><iframe id="f" sandbox="${sandbox}" src="/index.html" style="border:0;width:390px;height:844px"></iframe></body>` }));
  // The server forbids framing (CSP frame-ancestors); a preview host doesn't, so drop that here.
  await ctx.route(L.BASE + '/index.html', async r => { const res = await r.fetch(); const h = { ...res.headers() }; delete h['content-security-policy']; delete h['x-frame-options']; await r.fulfill({ response: res, headers: h }); });
  await ctx.route(L.BASE + '/api/**', r => r.abort());
  // An opaque-origin frame fetches the bank cross-origin; a preview host serves files publicly.
  await ctx.route(L.BASE + '/data/**', async r => { const res = await r.fetch(); await r.fulfill({ response: res, headers: { ...res.headers(), 'access-control-allow-origin': '*' } }); });
  await page.goto(L.BASE + '/__host');
  const frame = page.frames().find(f => f !== page.mainFrame());
  return { ctx, page, frame, logs };
}

(async () => {
  // Chrome's local-network checks block an opaque-origin frame from loading localhost files;
  // a real preview host is public, so switch those checks off for this run.
  const browser = await require('playwright').chromium.launch({ args: ['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,BlockInsecurePrivateNetworkRequests'] });
  try {
    for (const [label, sandbox] of [['A: allow-same-origin', 'allow-scripts allow-same-origin allow-forms allow-popups'], ['B: opaque origin', 'allow-scripts allow-forms allow-popups']]) {
      section('Sandboxed preview ' + label);
      const { ctx, frame, logs } = await openSandboxed(browser, sandbox);
      const loaded = await frame.waitForFunction(() => typeof allQuestions !== 'undefined' && allQuestions.length > 1000, null, { timeout: 30000 }).then(() => true).catch(() => false);
      check(loaded, 'app loads its questions');
      if (!loaded) { console.log(logs.slice(-10).join('\n')); await ctx.close(); continue; }
      check(await frame.evaluate(() => !document.getElementById('screen-onboarding').hidden), 'onboarding shows');
      await frame.click('#ob-skip');
      // practice: empty submit gives feedback
      await frame.evaluate(() => startQuestionSet(allQuestions.filter(q => !isFreeResponse(q)).slice(0, 3)));
      await frame.click('#quiz-submit');
      check(await frame.locator('#app-toast.show').isVisible(), 'empty submit shows an in-app message');
      await frame.evaluate(() => { currentSession.answers = currentSession.questions.map(q => q.answer); finishQuiz(); });
      check(await frame.evaluate(() => !document.getElementById('screen-results').hidden), 'practice finishes on results');
      // delete a session from history (used confirm())
      await frame.evaluate(() => { renderHistory(); go('screen-history'); });
      await frame.locator('.delete-history-btn').first().click();
      const dlg = await frame.locator('#confirm-dialog[open]').isVisible();
      check(dlg, 'delete-session confirmation appears (in-app dialog works in the sandbox)');
      if (dlg) { await frame.click('#confirm-ok'); await frame.waitForTimeout(250); }
      check(await frame.locator('.history-item').count() === 0, 'session deleted');
      // full test leave + resume
      await frame.evaluate(() => { go('screen-test-setup'); });
      await frame.click('[data-test="full"]');
      await frame.click('#quiz-exit-btn'); await frame.click('#confirm-ok'); await frame.waitForTimeout(250);
      check(await frame.locator('#ft-resume-card').isVisible(), 'full test can be left and shows Resume');
      await frame.click('#ft-discard'); await frame.click('#confirm-ok'); await frame.waitForTimeout(250);
      check(!(await frame.locator('#ft-resume-card').isVisible()), 'Discard works');
      // report with no API: queued, told so
      await frame.evaluate(() => openReportSheet(allQuestions[3]));
      await frame.click('#report-overlay button[type=submit]');
      await frame.waitForSelector('#db-thanks-title', { timeout: 15000 });
      check(/saved on this device/.test(await frame.locator('#db-thanks-body').innerText()), 'report without the API is queued and the student is told');
      await frame.click('[data-report-close]');
      // account screen explains there's no server
      await frame.evaluate(() => go('screen-account'));
      await frame.waitForSelector('.db-offline-card', { timeout: 15000 }).catch(() => {});
      check(await frame.locator('.db-offline-card').isVisible(), 'Account explains the sync server is unreachable');
      // reset all data
      await frame.evaluate(() => go('screen-settings'));
      await frame.click('#reset-app');
      check(await frame.locator('#confirm-dialog[open]').isVisible(), 'reset asks with the in-app dialog');
      const modalRefusals = logs.filter(l => /allow-modals/.test(l));
      check(modalRefusals.length === 0, 'no alert/confirm calls refused by the sandbox', modalRefusals.slice(0, 3));
      const pageErrors = logs.filter(l => l.startsWith('pageerror'));
      check(pageErrors.length === 0, 'no uncaught errors', pageErrors.slice(0, 3));
      await ctx.close();
    }
  } finally {
    await browser.close();
    L.done();
  }
})();
