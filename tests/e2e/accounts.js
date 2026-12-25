// Accounts against the real server: sign up, log in, wrong password, sync A -> B,
// offline then online, offline report queue, log out, delete account. Then whose progress is on the
// device: expired sessions, deleted accounts, a second person, two tabs, a lost network, full storage.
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

// ---- whose progress is on the device
const PW = 'correct horse battery';
let serial = 0;
const newEmail = who => `${who}${Date.now()}${serial++}@example.com`;
const LISTS = ['history', 'log', 'seen', 'mastered', 'imported'];
const all = (...tags) => Object.fromEntries(LISTS.map(l => [l, tags.slice().sort().join()]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// One item in each list, named after `tag`, written the way the app writes them.
async function addWork(page, tag) {
  await page.evaluate(tag => {
    const n = Date.now(), add = (k, v) => save(k, [...load(k, []), v]);
    add(KEY.history, { when: n, tag, mode: 'practice', score: 1, total: 1 });
    add(KEY.questionLog, { sid: n, t: n, mode: 'Practice', id: tag, section: 'math', topic: 'linear-equations', difficulty: 1, given: 'A', result: 'Correct', sec: 5, total: 5 });
    add(KEY.seen, tag); add(KEY.mastered, tag);
    add(KEY.imported, { id: 'imported-' + tag, prompt: tag, choices: { A: '1', B: '2' }, answer: 'A', section: 'math', topic: 'general', difficulty: 1, explanation: '' });
  }, tag);
  await page.waitForTimeout(3);   // the next item gets its own `when`
}
const listTags = keys => {
  const get = k => JSON.parse(keys['sat-app:' + k] || '[]');
  const names = a => a.sort().join();
  return { history: names(get('history').map(h => h.tag)), log: names(get('question-log').map(r => r.id)), seen: names(get('seen')), mastered: names(get('mastered')), imported: names(get('imported').map(q => q.id.slice(9))) };
};
const storageOf = page => page.evaluate(() => ({ ...localStorage }));
const onDevice = async page => listTags(await storageOf(page));
// What the account holds, read with a session of its own. null: that login doesn't work.
async function onServer(page, email) {
  const keys = await page.evaluate(async ([email, password]) => {
    const post = (p, b) => fetch('/api/' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    const r = await post('login', { email, password });
    if (!r.ok) return null;
    const { token } = await r.json();
    const got = await (await fetch('/api/progress', { headers: { Authorization: 'Bearer ' + token } })).json();
    return (await Daybreak.unpackRemote(got.data)).keys;
  }, [email, PW]);
  return keys && listTags(keys);
}
const token = page => page.evaluate(() => (JSON.parse(localStorage.getItem('sat-app:auth')) || {}).token || null);
const signedInAs = page => page.evaluate(() => { const a = JSON.parse(localStorage.getItem('sat-app:auth')) || {}; return a.token ? a.email : null; });
// Twice: the first call can join a sync that started before the latest change.
const sync = page => page.evaluate(async () => { await Daybreak.syncNow('manual'); return Daybreak.syncNow('manual'); });

// Fills in the form. `pick` answers the "another account" dialog: main | ok | cancel | Escape.
// Returns the dialog's text, or '' when none was shown.
async function submitAuth(page, mode, email, pick) {
  await page.evaluate(() => go('screen-account'));
  await page.click(`[data-acct="mode-${mode}"]`);
  await page.fill('.db-auth-form input[name=email]', email);
  await page.fill('.db-auth-form input[name=password]', PW);
  await page.click('.db-auth-form button[type=submit]');
  await page.waitForFunction(() => document.querySelector('#confirm-dialog[open]') || document.querySelector('.db-email') || document.querySelector('.db-offline-card'), null, { timeout: 6000 }).catch(() => {});
  const text = await page.locator('#confirm-dialog[open]').innerText({ timeout: 200 }).catch(() => '');
  if (text && pick === 'Escape') await page.keyboard.press('Escape');
  else if (text && pick) await page.click('#confirm-' + pick, { timeout: 2000 }).catch(() => {});
  return text;
}
// Same, then waits until that account is signed in and synced (the page may reload meanwhile).
async function enter(page, mode, email, pick) {
  const text = await submitAuth(page, mode, email, pick);
  const end = Date.now() + 12000;
  while (Date.now() < end) {
    const ok = await page.evaluate(e => {
      const a = JSON.parse(localStorage.getItem('sat-app:auth')) || {}, m = JSON.parse(localStorage.getItem('sat-app:sync-meta')) || {};
      return typeof allQuestions !== 'undefined' && allQuestions.length > 1000 && a.token && a.email === e && m.lastSyncedAt >= a.since && !m.dirty;
    }, email).catch(() => false);
    if (ok) return text;
    await page.waitForTimeout(100);
  }
  check(false, `${mode} as ${email} finished`, text);
  return text;
}
async function logOut(page) {
  await page.evaluate(() => go('screen-account'));
  await page.click('[data-acct="logout"]');
  await page.click('#confirm-ok');
  await page.waitForSelector('.db-auth-form, .db-offline-card', { timeout: 15000 });
}
// End the session on the server, so the next request from this device gets a 401.
async function expire(page) {
  await page.evaluate(t => fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: '{}' }), await token(page));
  await sync(page);
  check(!(await token(page)), 'the 401 logged this device out');
}
// Uses up all of localStorage except `spare` characters.
const fillStorage = (page, spare = 0) => page.evaluate(spare => {
  let s = '';
  for (let n = 4e6; n >= 1; n = Math.floor(n / 2)) { try { while (true) { Storage.prototype.setItem.call(localStorage, 'filler', s + 'x'.repeat(n)); s += 'x'.repeat(n); } } catch {} }
  localStorage.setItem('filler', s.slice(spare));
}, spare);

async function ownership(browser) {
  const open = () => L.openApp(browser, { storage: L.SKIPPED_PLAN });
  const devices = [];
  const device = async () => { const d = await open(); d.ctx.setDefaultTimeout(8000); devices.push(d); return d.page; };
  const probe = await device();   // only used to look at accounts from outside
  // A device where `email` signed up with one item in each list, named `tag`.
  const signedUp = async (email, tag) => { const p = await device(); await addWork(p, tag); await enter(p, 'signup', email); return p; };
  // One scenario. It starts on fresh devices, and one that breaks doesn't stop the rest.
  const part = async (name, fn) => {
    section(name);
    try { await fn(); } catch (e) { check(false, name + ' ran to the end', String(e.message).split('\n')[0]); }
    for (const d of devices.splice(1)) await d.ctx.close();
  };

  await part('Account deleted on another device, then the same email signs up again', async () => {
    const a = newEmail('ana'), p1 = await signedUp(a, 'a1'), p2 = await device();
    await enter(p2, 'login', a);
    await p2.evaluate(async pw => fetch('/api/account', { method: 'DELETE', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + JSON.parse(localStorage.getItem('sat-app:auth')).token }, body: JSON.stringify({ password: pw }) }), PW);
    await sync(p1);
    check(!(await token(p1)), 'device 1 is logged out by the 401');
    await p1.waitForTimeout(1100);   // accounts are told apart by email and creation second
    const text = await enter(p1, 'signup', a);
    check(!text, 'the same person isn\'t asked anything', text);
    check(same(await onDevice(p1), all('a1')), 'nothing on the device is lost', await onDevice(p1));
    check(same(await onServer(probe, a), all('a1')), 'the new account holds all of it', await onServer(probe, a));
  });

  // The plan, the streak and the plan's days live in one key each, so they need rules of their own.
  const PLAN = { v: 1, testDate: '2027-06-05', booked: true, target: 1400, minutes: 30, startDate: '2026-01-05', createdAt: '2026-01-05' };
  const planned = async email => {
    const p = await device();
    await p.evaluate(plan => { save(KEY.plan, plan); save(KEY.stats, { answered: 3000, correct: 2000, streak: 40, lastDay: localDay(-1) }); save(KEY.settings, { ...getSettings(), theme: 'dark' }); }, PLAN);
    await enter(p, 'signup', email);
    return p;
  };
  const kept = async p => { const [plan, stats, set] = [await L.ls(p, 'sat-app:plan'), await L.ls(p, 'sat-app:stats'), await L.ls(p, 'sat-app:settings')]; return { target: plan && plan.target, streak: stats && stats.streak, theme: set && set.theme }; };

  await part('Reset all data, then log in again: the account gives everything back', async () => {
    const a = newEmail('ana'), p = await planned(a);
    await p.evaluate(() => go('screen-settings'));
    await p.click('#reset-app');
    await Promise.all([p.waitForNavigation(), p.click('#confirm-ok')]);
    await L.waitReady(p);
    await enter(p, 'login', a);
    check(same(await kept(p), { target: 1400, streak: 40, theme: 'dark' }), 'plan, streak and settings are back', await kept(p));
  });

  await part('New phone: a question and a new plan before logging in', async () => {
    const a = newEmail('ana'), p1 = await planned(a), p2 = await device();
    await p2.evaluate(plan => { save(KEY.plan, { ...plan, target: 1200 }); bumpStats(1, 1); }, PLAN);
    await enter(p2, 'login', a);
    await sync(p1);
    check((await kept(p2)).streak === 40 && (await kept(p2)).target === 1400, 'the new phone gets the account\'s plan and streak', await kept(p2));
    check((await kept(p1)).streak === 40 && (await kept(p1)).target === 1400, 'the old phone keeps them', await kept(p1));
  });

  await part('Plan days finished on two devices are added together', async () => {
    const a = newEmail('ana'), p1 = await planned(a), p2 = await device();
    await enter(p2, 'login', a);
    const put = (p, days) => p.evaluate(days => save(KEY.planProgress, { days, sets: {}, checklist: {} }), days);
    await put(p1, { '2026-02-01': { done: true, answered: 15, correct: 9, total: 22 }, '2026-02-02': { test: true } });
    await p2.waitForTimeout(5);
    await put(p2, { '2026-02-01': { done: false, answered: 3, correct: 3, total: 22 }, '2026-02-03': { done: true } });
    await sync(p1); await sync(p2); await sync(p1);
    for (const p of [p1, p2]) {
      const d = (await L.ls(p, 'sat-app:plan-progress')).days;
      check(d['2026-02-01'].done && d['2026-02-01'].answered === 15 && d['2026-02-02'].test && d['2026-02-03'].done, 'no finished day is lost', d);
    }
  });

  await part('Session expired, then a different email signs up', async () => {
    const a = newEmail('ana'), p = await signedUp(a, 'a1');
    await expire(p);
    await addWork(p, 'a2');   // not in Ana's account
    await p.evaluate(() => go('screen-account'));
    const before = await storageOf(p);
    for (const pick of ['cancel', 'Escape']) {
      const b = newEmail('ben');
      const text = await submitAuth(p, 'signup', b, pick);
      check(text.includes(a) && text.includes(b) && /not be saved anywhere else/.test(text) && /lost/.test(text), 'the dialog names both accounts and says unsaved work would be lost', text);
      check(await p.evaluate(() => document.activeElement.id !== 'confirm-ok'), 'adding is not the default');
      await p.waitForTimeout(400);
      check(same(await storageOf(p), before), pick + ' leaves the device exactly as it was');
      check(await onServer(probe, b) === null, pick + ' creates no account');
    }
    const b = newEmail('ben');
    await enter(p, 'signup', b, 'main');
    check(same(await onDevice(p), all()), 'by default the new account starts empty', await onDevice(p));
    check(same(await onServer(probe, b), all()), 'and nothing of Ana\'s is uploaded to it', await onServer(probe, b));
    check(await p.evaluate(() => !allQuestions.some(q => q.id === 'imported-a1')), 'Ana\'s imported questions are gone from the open app too');
    check(same(await onServer(probe, a), all('a1')), 'Ana\'s account is untouched');
  });

  await part('The same, adding the progress on purpose', async () => {
    const a = newEmail('ana'), b = newEmail('ben'), p = await signedUp(a, 'a1');
    await expire(p);
    await addWork(p, 'a2');
    await enter(p, 'signup', b, 'ok');
    check(same(await onDevice(p), all('a1', 'a2')) && same(await onServer(probe, b), all('a1', 'a2')), 'choosing to add it keeps everything in the new account', [await onDevice(p), await onServer(probe, b)]);
  });

  await part('Session expired, then a different existing account logs in', async () => {
    const a = newEmail('ana'), b = newEmail('ben');
    const pb = await signedUp(b, 'b1');
    await pb.evaluate(() => { save(KEY.plan, { v: 1, testDate: '2027-06-05', minutes: 20, target: 1400, startDate: '2026-01-01' }); });
    await sync(pb);
    for (const [pick, tags] of [['main', ['b1']], ['ok', ['a1', 'b1']]]) {
      const p = await signedUp(a + pick, 'a1');
      await p.evaluate(() => { save(KEY.plan, { v: 1, testDate: '2027-03-06', minutes: 40, target: 1600, startDate: '2026-01-01' }); const s = getSettings(); s.theme = 'dark'; save(KEY.settings, s); });
      await sync(p);
      await expire(p);
      await enter(p, 'login', b, pick);
      check(same(await onDevice(p), all(...tags)), `${pick}: the device has ${tags}`, await onDevice(p));
      check(same(await onServer(probe, b), all(...tags)), `${pick}: Ben's account has ${tags}, so nothing of Ben's is lost`, await onServer(probe, b));
      check((await L.ls(p, 'sat-app:plan')).target === 1400, `${pick}: Ben keeps his own plan`, await L.ls(p, 'sat-app:plan'));
      check((await L.ls(p, 'sat-app:settings')).theme === 'dark', `${pick}: the device keeps its theme`);
      check(same(await onServer(probe, a + pick), all('a1')), `${pick}: Ana's account is untouched`);
    }
  });

  await part('Ana logs out, Ben logs in on the same browser, then Ana comes back', async () => {
    const a = newEmail('ana'), b = newEmail('ben');
    await signedUp(b, 'b1');
    const p = await signedUp(a, 'a1');
    await logOut(p);
    check((await L.text(p, '#screen-account')).includes('other than ' + a), 'the log-in text says a different account is asked first', await L.text(p, '#screen-account'));
    const text = await enter(p, 'login', b, 'main');
    check(text.includes(a) && /was saved to that account/.test(text), 'the dialog says Ana\'s progress was saved', text);
    check(same(await onDevice(p), all('b1')) && same(await onServer(probe, b), all('b1')), 'Ben gets only his own progress', [await onDevice(p), await onServer(probe, b)]);
    await addWork(p, 'b2');
    await logOut(p);
    await enter(p, 'login', a, 'main');
    check(same(await onDevice(p), all('a1')) && same(await onServer(probe, a), all('a1')), 'Ana gets hers back, without Ben\'s', [await onDevice(p), await onServer(probe, a)]);
    check(same(await onServer(probe, b), all('b1', 'b2')), 'Ben\'s last work was synced when he logged out', await onServer(probe, b));
    // Deleting the account here: the progress left behind is still Ana's.
    await p.evaluate(() => go('screen-account'));
    await p.click('.db-danger summary');
    await p.fill('.db-delete-form input[name=password]', PW);
    await p.click('.db-delete-form button[type=submit]');
    await p.click('#confirm-ok');
    await p.waitForSelector('.db-auth-form');
    const gone = await submitAuth(p, 'login', b, 'cancel');
    check(gone.includes(a) && /not be saved anywhere else/.test(gone) && !/log in as/.test(gone), 'after deleting an account, the next person is still asked, and isn\'t sent to a deleted account', gone);
    check(same(await onDevice(p), all('a1')), 'and cancelling keeps it');
  });

  for (const [how, leave] of [['log out', logOut], ['401', expire]]) await part('The same person comes back after ' + how, async () => {
    const a = newEmail('ana'), p1 = await signedUp(a, 'a1');
    await addWork(p1, 'a2'); await addWork(p1, 'a3');
    await sync(p1);
    const p2 = await device();
    await enter(p2, 'login', a);
    await leave(p1);
    await addWork(p1, 'offline');
    await p1.evaluate(() => { for (const k of [KEY.seen, KEY.mastered]) save(k, load(k, []).filter(x => x !== 'a3')); });   // cleared here while logged out
    await p2.evaluate(() => { const no = t => t !== 'a2'; save(KEY.history, load(KEY.history, []).filter(h => no(h.tag))); save(KEY.questionLog, load(KEY.questionLog, []).filter(r => no(r.id))); for (const k of [KEY.seen, KEY.mastered]) save(k, load(k, []).filter(no)); save(KEY.imported, load(KEY.imported, []).filter(q => no(q.id.slice(9)))); });
    await addWork(p2, 'other');
    await sync(p2);
    const text = await enter(p1, 'login', a);
    const want = all('a1', 'a3', 'offline', 'other');
    check(!text, how + ': no question asked', text);
    check(same(await onDevice(p1), want), how + ': offline work kept, a2 deleted elsewhere stays deleted, a3 comes back from the account', await onDevice(p1));
    check(same(await onServer(probe, a), want), how + ': and the account has the same', await onServer(probe, a));
  });

  await part('Progress made without an account, and devices from before owners were recorded', async () => {
    const b = newEmail('ben');
    await signedUp(b, 'b1');
    const p = await device();
    await addWork(p, 'free');
    const text = await enter(p, 'login', b);
    check(!text && same(await onDevice(p), all('b1', 'free')) && same(await onServer(probe, b), all('b1', 'free')), 'work done without an account merges in, no question', [text, await onDevice(p)]);

    // An old version's 401: the login is gone, the sync base is still there.
    const c = newEmail('cat'), old = await signedUp(c, 'c1');
    await old.evaluate(() => localStorage.removeItem('sat-app:auth'));
    const t2 = await enter(old, 'login', b);
    check(!t2 && same(await onDevice(old), all('b1', 'c1', 'free')) && same(await onServer(probe, b), all('b1', 'c1', 'free')), 'logged out by an old version: everything is kept and combined', [t2, await onDevice(old)]);

    // An old version logged in with the previous account's base and never finished a sync.
    const d = newEmail('dan'), stale = await signedUp(d, 'd1');
    const e = newEmail('eve'); await signedUp(e, 'e1');
    await stale.evaluate(async ([email, password]) => {
      const r = await (await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })).json();
      localStorage.setItem('sat-app:auth', JSON.stringify({ token: r.token, email, entitlements: {}, since: Date.now() }));
    }, [e, PW]);
    await stale.reload(); await L.waitReady(stale);
    await sync(stale);
    check(same(await onDevice(stale), all('d1', 'e1')) && same(await onServer(probe, e), all('d1', 'e1')), 'logged in by an old version with a wrong base: nothing is deleted', [await onDevice(stale), await onServer(probe, e)]);
  });

  await part('Two tabs', async () => {
    const a = newEmail('ana'), b = newEmail('ben');
    await signedUp(b, 'b1');
    const p = await signedUp(a, 'a1');
    const tab2 = await p.context().newPage();
    await tab2.addInitScript(() => window.addEventListener('storage', e => { if (window.deaf) e.stopImmediatePropagation(); }));
    await tab2.goto(L.BASE + '/'); await L.waitReady(tab2);
    await waitSynced(tab2); await tab2.waitForTimeout(1500);
    // Tab 2 practises after tab 1 logged out: tab 1 has to know that it isn't saved.
    await logOut(p);
    await addWork(tab2, 'a2');
    const text = await submitAuth(p, 'login', b, 'cancel');
    check(/not be saved anywhere else/.test(text), 'work done in the other tab counts as unsaved', text);
    // ...also when it happens while the dialog is up.
    await enter(p, 'login', a);
    await logOut(p);
    await submitAuth(p, 'login', b, null);
    await addWork(tab2, 'a3');
    await p.click('#confirm-main').catch(() => {});
    await p.waitForTimeout(1500);
    check(same(await onDevice(p), all('a1', 'a2', 'a3')) && !(await token(p)), 'work added while the dialog was up isn\'t replaced', await onDevice(p));
    check(/other tab/.test(await L.text(p, '.db-notice')), 'and the student is told why', await L.text(p, '.db-notice'));

    // Tab 2 has a sync of Ana's under way while tab 1 switches to Ben, and hasn't heard of it yet.
    await enter(p, 'login', a);
    const held = [];
    const far = await device();   // her answer holds something this device has never seen
    await enter(far, 'login', a);
    await addWork(far, 'a4');
    await sync(far);
    await tab2.evaluate(() => { window.deaf = window.notReloaded = true; });
    const anas = await tab2.evaluate(async t => (await fetch('/api/progress', { headers: { Authorization: 'Bearer ' + t } })).text(), await token(p));
    await tab2.route('**/api/progress', r => { held.push(r); });
    await tab2.evaluate(() => { Daybreak.syncNow('manual'); });
    await tab2.waitForTimeout(300);
    await logOut(p);
    await enter(p, 'login', b, 'main');
    check(held.length === 1 && await tab2.evaluate(() => window.notReloaded), 'tab 2 is still waiting for its answer');
    await held[0].fulfill({ status: 200, contentType: 'application/json', body: anas });
    await tab2.unroute('**/api/progress');
    await tab2.waitForTimeout(800);
    check(same(await onDevice(p), all('b1')) && same(await onServer(probe, b), all('b1')), 'a late answer for Ana isn\'t merged into Ben\'s', [await onDevice(p), await onServer(probe, b)]);

    // Tab 2 has a full test of Ana's open while tab 1 switches to Ben.
    await logOut(p);
    await enter(p, 'login', a, 'main');
    await tab2.reload(); await L.waitReady(tab2);
    await tab2.evaluate(() => { startFullSat(); });
    await tab2.waitForFunction(() => ftInModule());
    await logOut(p);
    await Promise.all([tab2.waitForNavigation(), enter(p, 'login', b, 'main')]);
    await L.waitReady(tab2);
    check(await tab2.evaluate(() => !fullSatState && !allQuestions.some(q => q.id === 'imported-a1')), 'tab 2 drops Ana\'s open test and questions');
    await sync(p); await sync(tab2);
    check(await p.evaluate(() => !localStorage.getItem('sat-app:full-test-progress')), 'Ana\'s open test isn\'t handed to Ben');
    check(same(await onDevice(p), all('b1')) && same(await onServer(probe, b), all('b1')), 'Ben has only his own progress', [await onDevice(p), await onServer(probe, b)]);
    const { seen, ...hers } = await onServer(probe, a);   // the full test added its questions to `seen`
    check(Object.values(hers).every(v => v === 'a1,a2,a3,a4'), 'Ana\'s account has all of hers', hers);

    // A late 401 for an old login must not log out the person who is signed in now.
    await tab2.route('**/api/progress', async r => { held.push(r); });
    await tab2.evaluate(() => { Daybreak.syncNow('manual'); });
    await tab2.waitForTimeout(300);
    await logOut(p);
    await enter(p, 'login', b);
    await held[1].fulfill({ status: 401, contentType: 'application/json', body: '{"error":"x","code":"unauthorized"}' });
    await tab2.waitForTimeout(500);
    check(await signedInAs(p) === b, 'a late 401 doesn\'t log out the current login', await signedInAs(p));
  });

  await part('Two tabs sync at once: tab 2 downloads first but merges last', async () => {
    const a = newEmail('ana'), p = await signedUp(a, 'a1');
    const tab2 = await p.context().newPage();
    await tab2.goto(L.BASE + '/'); await L.waitReady(tab2);
    await waitSynced(tab2); await tab2.waitForTimeout(1500);
    await addWork(p, 'a2');
    await tab2.route('**/api/progress', async r => {
      if (r.request().method() !== 'GET') return r.continue();
      const res = await r.fetch(); await sync(p); await r.fulfill({ response: res });
    }, { times: 1 });
    await sync(tab2);
    check(same(await onDevice(p), all('a1', 'a2')) && same(await onServer(probe, a), all('a1', 'a2')), 'two tabs syncing at once lose nothing', [await onDevice(p), await onServer(probe, a)]);
  });

  await part('The network drops in the middle of logging in', async () => {
    const a = newEmail('ana'), b = newEmail('ben');
    await signedUp(b, 'b1');
    const p = await signedUp(a, 'a1');
    await expire(p);
    await addWork(p, 'a2');
    const before = await storageOf(p);
    for (const path of ['**/api/login', '**/api/progress']) {
      await p.route(path, r => r.abort());
      await submitAuth(p, 'login', b, 'main');
      await p.waitForSelector('.db-offline-card', { timeout: 6000 }).catch(() => {});
      check(same(await storageOf(p), before), `lost at ${path.slice(3)}: the device is exactly as it was`, await onDevice(p));
      check(!(await token(p)) && /can't reach/.test(await L.text(p, '#screen-account')), 'still logged out, and the screen says why', await L.text(p, '#screen-account'));
      await p.unroute(path);
      await p.click('[data-acct="retry"]', { timeout: 3000 }).catch(() => {});
      await p.waitForSelector('.db-auth-form', { timeout: 5000 }).catch(() => {});
    }
    // Same person: logged in, but the first sync is lost.
    await p.route('**/api/progress', r => r.abort());
    await submitAuth(p, 'login', a);
    await p.waitForTimeout(800);
    check(same(await onDevice(p), all('a1', 'a2')), 'the owner loses nothing', await onDevice(p));
    await p.unroute('**/api/progress');
    await p.reload(); await L.waitReady(p); await sync(p);
    check(same(await onDevice(p), all('a1', 'a2')) && same(await onServer(probe, a), all('a1', 'a2')), 'and the next sync finishes the job', await onServer(probe, a));
    // Added on purpose, first sync lost.
    await expire(p);
    await p.route('**/api/progress', r => r.abort());
    await submitAuth(p, 'login', b, 'ok');
    await p.waitForTimeout(800);
    await p.unroute('**/api/progress');
    await p.reload(); await L.waitReady(p); await sync(p);
    check(same(await onDevice(p), all('a1', 'a2', 'b1')) && same(await onServer(probe, b), all('a1', 'a2', 'b1')), 'added on purpose: combined at the next sync, nothing deleted', await onServer(probe, b));
  });

  await part('Storage is full', async () => {
    const a = newEmail('ana'), b = newEmail('ben');
    const pb = await signedUp(b, 'b1');
    // Random text, so Ben's copy is too big for what is left on Ana's device but fine for the server.
    await pb.evaluate(() => { const r = () => Math.random().toString(36).slice(2); save(KEY.imported, [...load(KEY.imported, []), { id: 'imported-big', prompt: Array.from({ length: 9000 }, r).join(''), choices: { A: '1', B: '2' }, answer: 'A', section: 'math', topic: 'general', difficulty: 1 }]); });
    await sync(pb);
    const p = await signedUp(a, 'a1');
    await expire(p);
    await p.evaluate(() => go('screen-account'));
    await fillStorage(p);
    const before = await storageOf(p);
    for (const [who, pick] of [[b, 'main'], [b, 'ok'], [a, null]]) {
      await submitAuth(p, 'login', who, pick);
      await p.waitForFunction(() => /storage is full/.test((document.querySelector('.db-auth-form .db-form-error') || {}).textContent), null, { timeout: 5000 }).catch(() => {});
      check(/storage is full/.test(await L.text(p, '.db-auth-form .db-form-error')), `${pick || 'same person'}: says the storage is full`, await L.text(p, '#screen-account'));
      const now = await storageOf(p);
      check(same(Object.entries(now).sort(), Object.entries(before).sort()), `${pick || 'same person'}: the device is exactly as it was`, await onDevice(p));
    }
    check((await onServer(probe, b)).history === 'b1' && same(await onServer(probe, a), all('a1')), 'neither account changed');
    // Room to log in, but not for Ben's big question: it must survive in the account.
    await fillStorage(p, 3000);
    await submitAuth(p, 'login', b, 'ok');
    await p.waitForSelector('.db-email', { timeout: 8000 }).catch(() => {});
    await p.waitForFunction(() => /storage is full/.test(document.getElementById('screen-account').textContent), null, { timeout: 5000 }).catch(() => {});
    check(/storage is full/.test(await L.text(p, '#screen-account')), 'the student is told that not everything fits on this device', await L.text(p, '#screen-account'));
    await sync(p); await sync(p);
    check((await onServer(probe, b)).imported === 'a1,b1,big', 'what didn\'t fit isn\'t deleted from the account', await onServer(probe, b));
    await p.evaluate(() => localStorage.removeItem('filler'));
    await sync(p);
    check((await onDevice(p)).imported === 'a1,b1,big', 'and arrives once there is room', await onDevice(p));
  });
  await devices[0].ctx.close();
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

    await ownership(browser);
  } finally {
    await browser.close();
    L.done();
  }
})();
