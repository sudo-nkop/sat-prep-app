// Password reset by email, the age check at sign-up, and the privacy, terms and refund pages.
// Needs no running server: starts server/app.py itself, plus a stand-in for the email service.
// Run: node tests/e2e/reset_age_legal.js      (SHOTS=/some/dir also saves screenshots)
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const PORT = Number(process.env.RESET_PORT || 8767);
process.env.BASE_URL = `http://localhost:${PORT}`;   // before lib.js reads it
const L = require('./lib');
const { check, section } = L;
const PW = 'correct horse battery';

const mails = [];
const mailServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => { mails.push(JSON.parse(body)); res.end('{}'); });
});

function startApp(env, port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daybreak-e2e-'));
  return spawn('python3', [path.join(__dirname, '../../server/app.py'), '--port', String(port), '--db', path.join(dir, 'qa.db')],
    { env: { ...process.env, RATE_LIMIT_SIGNUP: '1000/60', RATE_LIMIT_LOGIN: '1000/60', ...env }, stdio: 'ignore' });
}
async function up(base) {
  for (let i = 0; i < 100; i++) {
    if (await fetch(base + '/api/health').then(r => r.ok, () => false)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}
async function lastLink(count) {
  for (let i = 0; i < 50 && mails.length < count; i++) await new Promise(r => setTimeout(r, 100));
  return (/http:\S+#reset=\S+/.exec((mails[count - 1] || {}).text) || [''])[0];
}
const api = (method, p, body, token) => fetch(process.env.BASE_URL + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) });
const signup = email => api('POST', '/api/signup', { email, password: PW, birth: '2008-05' });
const canLogIn = async (email, password) => (await api('POST', '/api/login', { email, password })).ok;
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name + '.png'), fullPage: true }); };
const click = (page, name) => page.click(`#screen-account [data-acct="${name}"]`);
const submit = page => page.click('.db-auth-form button[type=submit]');

(async () => {
  await new Promise(r => mailServer.listen(0, '127.0.0.1', r));
  const app = startApp({ RESEND_API_KEY: 'test', MAIL_FROM: "Conti's Review <no-reply@example.com>", APP_URL: process.env.BASE_URL,
    MAIL_API_URL: `http://127.0.0.1:${mailServer.address().port}/emails` }, PORT);
  const off = startApp({ RESEND_API_KEY: '' }, PORT + 1);
  const browser = await L.launch();
  const allErrors = [];
  const open = async (opts = {}) => { const d = await L.openApp(browser, { storage: L.SKIPPED_PLAN, ...opts }); allErrors.push(d.errors); return d; };
  try {
    await up(process.env.BASE_URL);
    await up(`http://localhost:${PORT + 1}`);

    section('Sign-up asks for a birth date');
    const { page: p } = await open();
    const sent = [];
    p.on('request', r => { if (r.url().includes('/api/signup')) sent.push(JSON.parse(r.postData())); });
    await p.click('#account-btn');
    await p.waitForSelector('.db-birth');
    const words = await L.text(p, '#screen-account');
    check(!/\b1[0-9]\b|under|older|age\b/i.test(words), 'the form gives no hint about the age that matters', words);
    check(await p.evaluate(() => !document.querySelector('[name=birthMonth]').value && !document.querySelector('[name=birthYear]').value), 'nothing is filled in beforehand');
    await shot(p, 'signup');
    await p.fill('input[name=email]', 'kid@example.com');
    await p.fill('input[name=password]', PW);
    await submit(p);
    check(/month/.test(await L.text(p, '#db-auth-birth-err')), 'missing month');
    await p.selectOption('[name=birthMonth]', '3');
    for (const bad of ['', '08', 'abcd', '1800', '2999']) {
      await p.fill('[name=birthYear]', bad);
      await submit(p);
      check(/year/.test(await L.text(p, '#db-auth-birth-err')), `year "${bad}" is refused`);
    }
    await p.fill('[name=birthYear]', String(new Date().getFullYear() - 10));
    await submit(p);
    await p.waitForSelector('#screen-account .db-notice');
    check(/can't create an account/.test(await L.text(p, '#screen-account')) && await p.locator('.db-auth-form').count() === 0, 'a 10-year-old gets no account');
    check(sent.length === 0, 'and nothing they typed was sent', sent);
    await shot(p, 'refused');
    await p.reload(); await L.waitReady(p);
    await p.click('#account-btn');
    await p.waitForSelector('#screen-account .db-notice');
    check(await p.locator('.db-birth').count() === 0, 'reloading doesn\'t give another try');
    check(!JSON.stringify(await p.evaluate(() => ({ ...localStorage }))).includes('kid@example.com'), 'their email isn\'t kept on the device');
    await p.evaluate(() => Daybreak.openReportSheet(null));
    check(await p.locator('#report-overlay input[name=email]').count() === 0, 'and reports don\'t ask them for one');
    await p.fill('#report-overlay textarea', 'something broke');
    await p.click('#report-overlay button[type=submit]');
    await p.waitForSelector('#db-thanks-title');
    check(true, 'a report still sends');
    await p.click('#report-overlay [data-report-close]');
    await click(p, 'mode-login');
    check(await p.locator('.db-auth-form').count() === 1, 'logging in to an existing account still works');

    section('Forgot password');
    const email = 'ana@example.com';
    await signup(email);
    await p.fill('input[name=email]', email);
    await p.click('text=Forgot your password?');
    await p.waitForSelector('.db-forgot-form');
    await p.fill('.db-forgot-form input[name=email]', 'nope');
    await submit(p);
    check(/name@example/.test(await L.text(p, '#db-forgot-email-err')), 'a bad email is caught');
    await p.fill('.db-forgot-form input[name=email]', 'ghost@example.com');
    await shot(p, 'forgot');
    await submit(p);
    await p.waitForSelector('#screen-account .db-notice');
    const ghost = (await L.text(p, '#screen-account .db-notice')).replace('ghost@', '');
    await p.click('text=Forgot your password?');
    await p.fill('.db-forgot-form input[name=email]', email);
    await submit(p);
    await p.waitForSelector('#screen-account .db-notice');
    check((await L.text(p, '#screen-account .db-notice')).replace('ana@', '') === ghost, 'the answer is the same with and without an account', ghost);
    await shot(p, 'sent');
    const link = await lastLink(1);
    check(mails.length === 1 && mails[0].to[0] === email && !!link, 'only the real account gets an email', mails);

    section('The link, in another browser');
    const { page: q } = await open({ path: link.split('/').slice(3).join('/') });
    await q.waitForSelector('.db-reset-form');
    check(!q.url().includes('reset'), 'the token leaves the address bar', q.url());
    await shot(q, 'reset');
    await q.fill('.db-reset-form input', 'short');
    await submit(q);
    check(/8 characters/.test(await L.text(q, '#db-reset-pw-err')), 'a short password is caught');
    await q.fill('.db-reset-form input', 'brand new password');
    await submit(q);
    await q.waitForFunction(() => /is changed/.test((document.querySelector('#screen-account .db-notice') || {}).textContent));
    check(await q.inputValue('.db-auth-form input[name=email]') === email, 'log in opens with the email filled in');
    check(!(await canLogIn(email, PW)) && await canLogIn(email, 'brand new password'), 'only the new password works');
    await q.fill('.db-auth-form input[name=password]', 'brand new password');
    await submit(q);
    await q.waitForSelector('.db-email');
    check(await L.text(q, '.db-email') === email, 'and logs in');

    section('Links that no longer work, and a device that is logged in');
    await q.goto(link);   // same page, only the # changes
    await q.waitForSelector('.db-reset-form');
    await q.fill('.db-reset-form input', 'another password');
    await submit(q);
    await q.waitForFunction(() => /already used/.test((document.querySelector('#screen-account .db-notice') || {}).textContent));
    check(await canLogIn(email, 'brand new password'), 'a used link changes nothing');
    await api('POST', '/api/password/forgot', { email });
    await q.goto(await lastLink(2));
    await q.waitForSelector('.db-reset-form');
    await q.evaluate(() => go('screen-home'));
    await q.evaluate(() => go('screen-account'));
    check(await q.locator('.db-email').count() === 1, 'leaving the page drops the link');
    await q.goto(await lastLink(2));
    await q.waitForSelector('.db-reset-form');
    await q.fill('.db-reset-form input', 'third password');
    await submit(q);
    await q.waitForFunction(() => /is changed/.test((document.querySelector('#screen-account .db-notice') || {}).textContent));
    check(!(await q.evaluate(() => JSON.parse(localStorage.getItem('sat-app:auth')).token)), 'this device is logged out too');
    check(await q.locator('.db-auth-form').count() === 1, 'and shows the log-in form');

    section('A brand-new device opens the link before onboarding');
    await api('POST', '/api/password/forgot', { email });
    const { page: n } = await open({ storage: null, path: (await lastLink(3)).split('/').slice(3).join('/') });
    await n.waitForSelector('.db-reset-form', { state: 'visible' });
    check(true, 'the form shows');

    section('Email not set up on the server');
    const { page: o } = await open();
    await o.route('**/api/password/forgot', async r => { const res = await r.fetch({ url: `http://localhost:${PORT + 1}/api/password/forgot` }); await r.fulfill({ response: res }); });
    await o.click('#account-btn');
    await click(o, 'mode-login');
    await o.click('text=Forgot your password?');
    await o.fill('.db-forgot-form input', email);
    await submit(o);
    await o.waitForSelector('.db-forgot-form .db-form-error:not([hidden])');
    check(/Report a problem in Settings/.test(await L.text(o, '.db-forgot-form')), 'it says how to get help instead');

    section('Legal pages');
    for (const [name, text] of [['privacy', /birth month and year/], ['terms', /at least 13/], ['refunds', /within 7 days/]]) {
      for (const width of [360, 1280]) {
        const ctx = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block' });
        const l = await ctx.newPage();
        const res = await l.goto(`${process.env.BASE_URL}/${name}.html`);
        const body = await l.innerText('body');
        check(res.ok() && text.test(body) && /independent developer/.test(body) && /Report a problem/.test(body), `${name} at ${width}px`);
        check(await l.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} at ${width}px doesn't scroll sideways`);
        if (width === 360) await shot(l, name);
        await ctx.close();
      }
    }
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const l = await ctx.newPage();
    await l.route('**/config.js', async r => { const res = await r.fetch(); await r.fulfill({ response: res, body: (await res.text()).replace("supportEmail: ''", "supportEmail: 'help@example.com'").replace('operator: null', "operator: 'Example Co'").replace('operatorCountry: null', "operatorCountry: 'Exampleland'") }); });
    await l.goto(`${process.env.BASE_URL}/privacy.html`);
    check(/run by Example Co \(Exampleland\)/.test(await l.innerText('body')) && await l.locator('a[href="mailto:help@example.com"]').count() === 1, 'name, country and email come from config.js');
    for (const from of ['landing.html']) {
      await l.goto(`${process.env.BASE_URL}/${from}`);
      check(await l.evaluate(() => ['privacy', 'terms', 'refunds'].every(p => document.querySelector(`.lp-footer a[href="${p}.html"]`))), from + ' links to all three');
    }
    await ctx.close();
    for (const screen of ['about', 'account']) {
      await o.evaluate(s => go('screen-' + s), screen);
      check(await o.locator(`#screen-${screen} .db-legal-links a`).count() === 3, screen + ' links to all three');
    }
    check(allErrors.flat().length === 0, 'no console errors', allErrors.flat());
  } catch (e) {
    check(false, 'ran to the end', String(e.stack).slice(0, 600));
  } finally {
    await browser.close();
    app.kill(); off.kill(); mailServer.close();
  }
  L.done();
})();
