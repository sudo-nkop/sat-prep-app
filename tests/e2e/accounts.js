// Accounts against the real server: sign up, log in, wrong password, sync A -> B,
// offline then online, offline report queue, log out, delete account.
// Server: ADMIN_TOKEN=qa-admin RATE_LIMIT_SIGNUP=1000/3600 RATE_LIMIT_LOGIN=1000/300 python3 server/app.py --port 8765 --db /tmp/qa.db
// Run:    BASE_URL=http://localhost:8765 node tests/e2e/accounts.js
'use strict';
const L = require('./lib');
const { check, section } = L;

async function quickSession(page, n, correct) {
  await page.evaluate(([n, c]) => {
    startQuestionSet(allQuestions.filter(q => !isFreeResponse(q)).slice(200 + Math.floor(Math.random() * 3000)).slice(0, n), { label: 'sync' });
    currentSession.questions.forEach((q, i) => { currentSession.answers[i] = i < c ? q.answer : ['A', 'B', 'C', 'D'].find(l => q.choices[l] && l !== q.answer); });
    finishQuiz();
  }, [n, correct]);
}
async function waitSynced(page, ms = 10000) {
  await page.waitForFunction(() => { const m = JSON.parse(localStorage.getItem('sat-app:sync-meta') || '{}'); return m.lastSyncedAt && !m.dirty; }, null, { timeout: ms }).catch(() => {});
  return page.evaluate(() => JSON.parse(localStorage.getItem('sat-app:sync-meta') || '{}'));
}

(async () => {
  const browser = await L.launch();
  const email = `qa${Date.now()}@example.com`;
  const pw = 'correct horse battery';
  try {
    section('Sign up: validation, create, email taken');
    const A = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
    const pa = A.page;
    await quickSession(pa, 6, 4);   // progress made before signing up
    await pa.click('#account-btn');
    await pa.waitForSelector('.db-auth-form');
    await pa.fill('input[name=email]', 'not-an-email');
    await pa.fill('input[name=password]', 'short');
    await pa.click('.db-auth-form button[type=submit]');
    check((await L.text(pa, '#db-auth-email-err')).includes('Enter an email'), 'bad email message under the field');
    await pa.fill('input[name=email]', email);
    await pa.click('.db-auth-form button[type=submit]');
    check((await L.text(pa, '#db-auth-pw-err')).includes('8 characters'), 'short password message');
    await pa.fill('input[name=password]', pw);
    await pa.click('.db-auth-form button[type=submit]');
    await pa.waitForSelector('.db-email', { timeout: 10000 });
    check((await L.text(pa, '.db-email')) === email, 'signed in after sign-up');
    const metaA = await waitSynced(pa);
    check(metaA.lastSyncedAt > 0, 'first sync uploaded this device\'s progress', metaA);
    check(await pa.locator('#account-btn.db-signed-in').count() === 1, 'account icon shows signed-in state');

    section('Device B: wrong password, then log in and receive A\'s progress');
    const B = await L.openApp(browser);   // brand-new device, onboarding showing
    const pb = B.page;
    await pb.waitForSelector('#screen-onboarding:not([hidden])');
    await pb.click('#ob-login');
    await pb.waitForSelector('.db-auth-form');
    // sign-up with the same email -> told to log in
    await pb.fill('input[name=email]', email.toUpperCase());
    await pb.fill('input[name=password]', 'whatever123');
    await pb.click('.db-auth-form button[type=submit]');
    await pb.waitForSelector('.db-notice');
    check((await L.text(pb, '.db-notice')).includes('already an account'), 'existing email (any case) switches to Log in');
    await pb.fill('input[name=password]', 'wrong password!');
    await pb.click('.db-auth-form button[type=submit]');
    await pb.waitForFunction(() => [...document.querySelectorAll('#db-auth-pw-err, .db-form-error')].some(e => !e.hidden && e.textContent), null, { timeout: 10000 });
    const wrongMsg = await pb.evaluate(() => [...document.querySelectorAll('#db-auth-pw-err, .db-form-error')].map(e => e.hidden ? '' : e.textContent).join(''));
    check(/don't match/.test(wrongMsg), 'wrong password message', wrongMsg);
    await pb.fill('input[name=password]', pw);
    await pb.click('.db-auth-form button[type=submit]');
    await pb.waitForSelector('.db-email', { timeout: 10000 });
    await waitSynced(pb);
    const histB = await L.ls(pb, 'sat-app:history');
    check(histB && histB.length === 1 && histB[0].score === 4, 'B received A\'s history after log-in', histB);
    const planB = await L.ls(pb, 'sat-app:plan');
    check(planB && planB.skipped, 'B received the plan state (no onboarding loop)', planB);
    await pb.click('#back-btn');
    check(await L.visible(pb, '#screen-home') && !(await L.visible(pb, '#screen-onboarding')), 'B lands on Home, not onboarding');
    check((await L.text(pb, '#stat-questions')).trim() === '6', 'B home stats include A\'s answers', await L.text(pb, '#stat-questions'));

    section('Offline on A, then back online; both devices end up with everything');
    await A.ctx.setOffline(true);
    await quickSession(pa, 5, 5);
    await pa.waitForTimeout(2500);   // auto-sync after the session fails while offline
    await pa.evaluate(() => go('screen-account'));
    await pa.click('[data-acct="sync"]').catch(() => {});
    await pa.waitForTimeout(1500);
    const offTxt = await L.text(pa, '#screen-account');
    check(/offline|can't be reached/i.test(offTxt), 'offline sync explains progress is safe', offTxt.slice(0, 200));
    await quickSession(pb, 4, 1);   // B practices meanwhile
    await waitSynced(pb);
    await A.ctx.setOffline(false);
    await pa.evaluate(() => window.dispatchEvent(new Event('online')));
    const mA = await waitSynced(pa, 15000);
    check(mA.lastSyncedAt && !mA.dirty, 'A syncs by itself when back online', mA);
    await pb.evaluate(() => Daybreak.syncNow('manual'));
    const hA = await L.ls(pa, 'sat-app:history'), hB = await L.ls(pb, 'sat-app:history');
    check(hA.length === 3 && hB.length === 3, 'both devices have all 3 sessions', [hA.length, hB.length]);
    const logA = await L.ls(pa, 'sat-app:question-log');
    check(logA.length === 15, 'question log merged (6 + 5 + 4 rows)', logA.length);

    section('Deleting a session on one device removes it on the other');
    await pa.evaluate(() => deleteHistorySession(getHistory()[getHistory().length - 1].when));
    await pa.evaluate(() => Daybreak.syncNow('manual'));
    await pb.evaluate(() => Daybreak.syncNow('manual'));
    check((await L.ls(pb, 'sat-app:history')).length === 2, 'deletion synced to B');

    section('Offline report queue');
    await B.ctx.setOffline(true);
    await pb.evaluate(() => openReportSheet(allQuestions[5]));
    const msg = 'QA offline report ' + Date.now();
    await pb.fill('#report-overlay textarea[name=message]', msg);
    await pb.click('#report-overlay button[type=submit]');
    await pb.waitForSelector('#db-thanks-title');
    check(/saved on this device/.test(await L.text(pb, '#db-thanks-body')), 'offline report is queued');
    check((await L.ls(pb, 'sat-app:report-queue')).length === 1, 'queue has 1 report');
    await pb.click('[data-report-close]');
    await B.ctx.setOffline(false);
    await pb.evaluate(() => window.dispatchEvent(new Event('online')));
    await pb.waitForFunction(() => JSON.parse(localStorage.getItem('sat-app:report-queue') || '[]').length === 0, null, { timeout: 10000 }).catch(() => {});
    const r = await pb.evaluate(async t => (await fetch('/api/admin/reports?status=all', { headers: { Authorization: 'Bearer ' + t } })).json(), L.ADMIN_TOKEN);
    const got = r.reports.find(x => x.message === msg);
    check(got && got.email === email, 'queued report delivered once online, linked to the account', got);

    section('Log out and delete account');
    await pb.evaluate(() => go('screen-account'));
    await pb.click('[data-acct="logout"]');
    check(await pb.locator('#confirm-dialog[open]').isVisible(), 'log out asks first (in-app dialog)');
    await pb.click('#confirm-ok'); await pb.waitForTimeout(250);
    await pb.waitForSelector('.db-auth-form');
    check((await L.ls(pb, 'sat-app:history')).length === 2, 'log out keeps progress on the device');
    await pa.evaluate(() => go('screen-account'));
    await pa.click('.db-danger summary');
    await pa.fill('.db-delete-form input[name=password]', 'nope nope nope');
    await pa.click('.db-delete-form button[type=submit]');
    await pa.click('#confirm-ok'); await pa.waitForTimeout(250);
    await pa.waitForFunction(() => !document.getElementById('db-del-err').hidden);
    check((await L.text(pa, '#db-del-err')).includes('incorrect'), 'delete with wrong password refused');
    await pa.fill('.db-delete-form input[name=password]', pw);
    await pa.click('.db-delete-form button[type=submit]');
    await pa.click('#confirm-ok'); await pa.waitForTimeout(250);
    await pa.waitForSelector('.db-auth-form', { timeout: 10000 });
    check((await L.text(pa, '.db-notice')).includes('account is deleted'), 'account deleted');
    const login = await pa.evaluate(async ([e, p]) => (await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: e, password: p }) })).status, [email, pw]);
    check(login === 401, 'deleted account can no longer log in', login);
    const errs = [...L.filterErrors(A.errors), ...L.filterErrors(B.errors)].filter(e => !/40[13]|Failed to fetch|ERR_INTERNET_DISCONNECTED/.test(e));
    check(errs.length === 0, 'no unexpected console errors', errs);
    await A.ctx.close(); await B.ctx.close();
  } finally {
    await browser.close();
    L.done();
  }
})();
