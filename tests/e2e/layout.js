// Layout at 360x740, 390x844, 768x1024, 1280x800: horizontal scroll, clipped / overlapping text,
// tap targets, visible focus, a keyboard-only practice question, reduced motion.
// Screenshots go to $SHOTS (default /tmp/daybreak-shots).
// Server: ADMIN_TOKEN=qa-admin python3 server/app.py --port 8765 --db /tmp/qa.db
// Run:    BASE_URL=http://localhost:8765 node tests/e2e/layout.js
'use strict';
const fs = require('fs');
const L = require('./lib');
const { check, section } = L;
const SHOTS = process.env.SHOTS || '/tmp/daybreak-shots';
fs.mkdirSync(SHOTS, { recursive: true });

const VIEWPORTS = [[360, 740], [390, 844], [768, 1024], [1280, 800]];

// Problems on the visible screen: page wider than the viewport, text cut off, small tap targets.
function audit() {
  const out = { hscroll: document.documentElement.scrollWidth - window.innerWidth, clipped: [], small: [], overlap: [] };
  const vis = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('[hidden]') && !el.closest('[aria-hidden="true"]'); };
  const name = el => (el.id ? '#' + el.id : el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : el.tagName) + ' "' + (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 30) + '"';
  document.querySelectorAll('button, a[href], input:not([type=hidden]), select, summary, [role=radio]').forEach(el => {
    if (!vis(el) || el.closest('#calc-panel') || el.closest('.katex') || el.closest('.qstrip')) return;   // the strip scrolls sideways by design
    const r = el.getBoundingClientRect();
    if (r.right > window.innerWidth + 1 || r.left < -1) out.clipped.push('offscreen ' + name(el));
    // inline text links inside a paragraph are exempt (WCAG 2.5.8 inline exception)
    const inline = getComputedStyle(el).display === 'inline' || el.closest('p');
    if (!inline && el.type !== 'radio' && el.type !== 'checkbox' && (r.height < 44 || r.width < 44)) out.small.push(name(el) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
  });
  document.querySelectorAll('h1,h2,h3,p,span,strong,small,label,li,td,th,button,div').forEach(el => {
    if (!vis(el) || el.children.length > 3 || el.closest('.katex') || el.closest('#calc-panel') || el.closest('.qstrip') || el.closest('pre') || el.closest('.passage-table') || el.closest('.db-plans-wrap') || el.closest('.cheatsheet-content')) return;
    const cs = getComputedStyle(el);
    if (el.classList.contains('sr-only') || el.getBoundingClientRect().width <= 1) return;   // visually hidden on purpose
    if ((cs.overflowX === 'hidden' || cs.overflow === 'hidden') && cs.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 2 && el.innerText.trim()) out.clipped.push('clipped ' + name(el));
  });
  return out;
}

async function auditScreens(page, label) {
  const screens = [
    ['home', async () => { await page.evaluate(() => { while (screenStack.length > 1) screenStack.pop(); go('screen-home', false); }); }],
    ['practice-setup', async () => page.click('[data-go="screen-practice-setup"]')],
    ['quiz-mc', async () => page.evaluate(() => startQuestionSet(allQuestions.filter(q => q.passage && q.passage.length > 600).slice(0, 2)))],
    ['quiz-explained', async () => page.evaluate(() => { const q = currentSession.questions[0]; currentSession.answers[0] = ['A', 'B', 'C', 'D'].find(l => l !== q.answer); submitAnswer(); })],
    ['quiz-fr', async () => page.evaluate(() => startQuestionSet(allQuestions.filter(q => q.type === 'free-response').slice(0, 1)))],
    ['test', async () => { await page.evaluate(() => { back(); startTest('math'); }); }],
    ['test-setup', async () => page.evaluate(() => { stopTimer(); currentSession = null; while (screenStack.length > 1) screenStack.pop(); go('screen-test-setup'); })],
    ['insights', async () => page.evaluate(() => go('screen-insights'))],
    ['plan-onboarding', async () => page.evaluate(() => Plan.onboard())],
    ['settings', async () => page.evaluate(() => go('screen-settings'))],
    ['account', async () => page.evaluate(() => go('screen-account'))],
    ['about', async () => page.evaluate(() => go('screen-about'))],
    ['history', async () => page.evaluate(() => { renderHistory(); go('screen-history'); })],
  ];
  const problems = [];
  for (const [name, open] of screens) {
    await open();
    await page.waitForTimeout(250);
    const a = await page.evaluate(audit);
    await page.screenshot({ path: `${SHOTS}/${label}-${name}.png`, fullPage: false });
    if (a.hscroll > 1) problems.push(`${name}: horizontal scroll ${a.hscroll}px`);
    a.clipped.forEach(c => problems.push(`${name}: ${c}`));
    a.small.forEach(c => problems.push(`${name}: small target ${c}`));
  }
  return problems;
}

(async () => {
  const browser = await L.launch();
  try {
    for (const [w, h] of VIEWPORTS) {
      section(`Layout ${w}x${h}`);
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN, viewport: { width: w, height: h } });
      const probs = await auditScreens(page, `${w}x${h}`);
      const scroll = probs.filter(p => p.includes('horizontal scroll'));
      const clip = probs.filter(p => p.includes('clipped') || p.includes('offscreen'));
      const small = probs.filter(p => p.includes('small target'));
      check(scroll.length === 0, `no horizontal scroll on any screen`, scroll);
      check(clip.length === 0, `no clipped or off-screen controls`, clip.slice(0, 10));
      check(small.length === 0, `tap targets >= 44px`, small.slice(0, 12));
      await ctx.close();
    }

    section('Keyboard-only practice question and visible focus');
    {
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      await page.evaluate(() => startQuestionSet(allQuestions.filter(q => !isFreeResponse(q) && !q.passage).slice(0, 2)));
      const focusInfo = [];
      let reachedChoice = false, reachedSubmit = false;
      for (let i = 0; i < 25 && !(reachedChoice && reachedSubmit); i++) {
        await page.keyboard.press('Tab');
        const f = await page.evaluate(() => {
          const el = document.activeElement; const cs = getComputedStyle(el);
          return { id: el.id, cls: el.className, outline: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0, shadow: cs.boxShadow !== 'none' };
        });
        focusInfo.push(f);
        if (String(f.cls).includes('choice')) reachedChoice = true;
        if (f.id === 'quiz-submit') reachedSubmit = true;
      }
      check(reachedChoice && reachedSubmit, 'Tab reaches the choices and Submit');
      const noRing = focusInfo.filter(f => !f.outline && !f.shadow);
      check(noRing.length === 0, 'every focused control shows a focus ring', noRing.slice(0, 5));
      // pick with keyboard
      await page.evaluate(() => document.querySelector('#q-choices .choice').focus());
      await page.keyboard.press('Enter');
      await page.evaluate(() => document.getElementById('quiz-submit').focus());
      await page.keyboard.press('Enter');
      check(await L.visible(page, '#q-explanation'), 'keyboard: choose + submit shows the explanation');
      const nextFocusable = await page.evaluate(() => { const n = document.getElementById('quiz-next'); return !n.hidden; });
      check(nextFocusable, 'Next is available after submitting');
      await ctx.close();
    }

    section('Reduced motion');
    {
      const { page, ctx } = await L.openApp(browser, { reducedMotion: 'reduce', storage: { 'sat-app:plan': { v: 1, testDate: '2027-03-13', booked: true, target: 1300, minutes: 30, startDate: '2026-12-01', createdAt: '2026-12-01' } } });
      const anim = await page.evaluate(() => {
        const long = [];
        document.querySelectorAll('*').forEach(el => {
          const cs = getComputedStyle(el);
          const dur = s => Math.max(...s.split(',').map(x => parseFloat(x) * (x.includes('ms') ? 1 : 1000)));
          if (cs.animationName !== 'none' && dur(cs.animationDuration) > 10 && el.offsetParent) long.push((el.className || el.tagName) + ' ' + cs.animationName + ' ' + cs.animationDuration);
        });
        return long;
      });
      check(anim.length === 0, 'no running animations with prefers-reduced-motion', anim.slice(0, 5));
      await ctx.close();
    }
  } finally {
    await browser.close();
    L.done();
  }
})();
