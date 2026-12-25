// Shared helpers for the end-to-end checks in tests/e2e/.
// Start a server first (see README.md), then: BASE_URL=http://localhost:8765 node tests/e2e/<file>.js
'use strict';
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://localhost:8765').replace(/\/+$/, '');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'qa-admin';
// www/config.js points at the production API; tests always use the server under test instead.
const sameOriginApi = () => Object.defineProperty(window, 'APP_CONFIG', {
  configurable: true,
  set(v) { Object.defineProperty(window, 'APP_CONFIG', { value: { ...v, apiBase: '' }, writable: true, configurable: true }); },
});

// Network noise this machine always produces (Desmos and cdnjs are blocked here).
const IGNORE = [/desmos\.com/i, /cdnjs/i, /ERR_NAME_NOT_RESOLVED/, /net::ERR_/, /Failed to load resource/];

let passed = 0, failed = 0;
const failures = [];
function check(cond, name, detail) {
  if (cond) { passed++; console.log('  ok   ' + name); }
  else { failed++; failures.push(name); console.log('  FAIL ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')); }
  return !!cond;
}
function section(name) { console.log('\n## ' + name); }
function done() {
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failures.length) console.log('Failed:\n - ' + failures.join('\n - '));
  process.exitCode = failed ? 1 : 0;
}

async function launch() { return chromium.launch(); }

// A fresh context (empty storage). opts.storage: {key: value} written before the app runs.
// opts.date: 'YYYY-MM-DDTHH:mm:ss' local time to pretend "now" is (Date is overridden, clock still ticks).
async function openApp(browser, opts = {}) {
  const ctx = await browser.newContext({
    viewport: opts.viewport || { width: 390, height: 844 },
    serviceWorkers: opts.serviceWorkers || 'block',
    reducedMotion: opts.reducedMotion || 'no-preference',
    colorScheme: opts.colorScheme || 'light',
    timezoneId: opts.timezoneId || 'America/New_York',
    ...(opts.context || {}),
  });
  const errors = [];
  await ctx.addInitScript(sameOriginApi);
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !IGNORE.some(r => r.test(m.text()))) errors.push('console: ' + m.text()); });
  page.on('dialog', d => { errors.push('native dialog: ' + d.type() + ': ' + d.message()); d.dismiss().catch(() => {}); });
  if (opts.storage) {
    await page.addInitScript(st => {
      try { if (sessionStorage.getItem('__seeded')) return; sessionStorage.setItem('__seeded', '1'); } catch { return; }
      for (const [k, v] of Object.entries(st)) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
    }, opts.storage);
  }
  if (opts.date) await fakeDate(page, opts.date);
  if (opts.init) await page.addInitScript(opts.init);
  if (opts.goto !== false) {
    await page.goto(BASE + '/' + (opts.path || ''), { waitUntil: 'load' });
    await waitReady(page);
  }
  return { ctx, page, errors };
}

async function fakeDate(page, iso) {
  await page.addInitScript(isoStr => {
    const target = new Date(isoStr).getTime();
    const RealDate = Date;
    const offset = target - RealDate.now();
    class FakeDate extends RealDate {
      constructor(...a) { if (a.length === 0) super(RealDate.now() + offset); else super(...a); }
      static now() { return RealDate.now() + offset; }
    }
    window.Date = FakeDate;
  }, iso);
}

// The birth date fields of the sign-up form.
async function fillBirth(page, month = 5, year = 2008) {
  await page.selectOption('.db-auth-form select[name=birthMonth]', String(month));
  await page.fill('.db-auth-form input[name=birthYear]', String(year));
}

async function waitReady(page) {
  await page.waitForFunction(() => typeof allQuestions !== 'undefined' && allQuestions.length > 1000, null, { timeout: 60000 });
}

// Skip onboarding by storing a "skipped" plan.
const SKIPPED_PLAN = { 'sat-app:plan': { v: 1, skipped: true, at: '2026-01-01' } };

async function visible(page, sel) { return page.locator(sel).first().isVisible().catch(() => false); }
async function text(page, sel) { return (await page.locator(sel).first().innerText().catch(() => '')) || ''; }
async function currentScreen(page) {
  return page.evaluate(() => [...document.querySelectorAll('section.screen')].filter(s => !s.hidden).map(s => s.id).join(','));
}
async function ls(page, key) { return page.evaluate(k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return localStorage.getItem(k); } }, key); }

// Answer the current practice question: correct=true picks the key, false picks a wrong choice.
async function answerCurrent(page, correct) {
  return page.evaluate(ok => {
    const s = currentSession, q = s.questions[s.idx];
    if (isFreeResponse(q)) {
      const inp = document.querySelector('.fr-input');
      inp.value = ok ? String(q.answer) : '999999';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      const letters = ['A', 'B', 'C', 'D'].filter(l => q.choices[l] != null);
      const pick = ok ? q.answer : letters.find(l => l !== q.answer);
      document.querySelector(`#q-choices .choice[data-letter="${pick}"]`).click();
    }
    return { id: q.id, topic: q.topic };
  }, correct);
}

function filterErrors(errors) { return errors.filter(e => !IGNORE.some(r => r.test(e))); }

module.exports = { BASE, ADMIN_TOKEN, check, section, done, launch, openApp, fakeDate, waitReady, fillBirth, SKIPPED_PLAN,
  visible, text, currentScreen, ls, answerCurrent, filterErrors, sameOriginApi };
