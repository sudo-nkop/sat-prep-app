// v2 feature module: paywall and Test-Date Pass (see docs/V2_ARCHITECTURE.md).
//
// One switch: APP_CONFIG.paywall. While it is false (the default) nothing here shows or blocks
// anything, and the app behaves exactly as before.
//
// With it on, a free student gets APP_CONFIG.freeLimits: questionsPerDay practice questions a
// day (local date; timed sections count, full tests don't), fullTests full adaptive tests, and
// drills for their `skills` weakest skills. The countdown plan, explanations, cheatsheets, sync
// and offline use stay free. At a limit the upgrade sheet opens.
//
// Grace period: until the student has APP_CONFIG.trial.minutes of practice (answer times from the
// question log, each capped at 5 minutes, plus the session in progress), the sheet also offers
// "Pay later", which lets them past that one limit (another block of questionsPerDay questions
// today, one more full test, or that one skill drill). The copy asks a little more each time.
// After the grace period the limits apply for real.
//
// A valid pass (entitlements.pass.until >= today, local date) or entitlements.earlyAccess on the
// logged-in account removes every limit. Checks run in the browser only; that is accepted.
//
// API (window.Paywall):
//   enabled()        the switch
//   hasPass()        pass or early access on the logged-in account
//   active()         enabled() && !hasPass(): the free limits apply
//   check(kind, ctx) kind 'question' | 'fullTest' | 'skill'. true = go ahead. false = the sheet is
//                    open; ctx.proceed() runs if they choose Pay later, ctx.onClose() if they close it.
//   usageToday()     { used, free, allowed, left }
//   trial()          { minutes, used, left, inGrace }
//   status()         { state: 'off'|'free'|'pass'|'early'|'expired', until, daysLeft }
//   skillLocked(t)   true if drills/details for that skill need the pass
//   open(kind)       opens the sheet by hand ('info' = no limit reached)
'use strict';

(function () {
  const CFG = window.APP_CONFIG || {};
  const LIMITS = Object.assign({ questionsPerDay: 25, fullTests: 1, skills: 3 }, CFG.freeLimits || {});
  const TRIAL_MIN = Math.max(0, Number((CFG.trial || {}).minutes ?? 120));
  const MAX_SEC_PER_ANSWER = 300;   // idle time past 5 minutes on one question doesn't count
  const FINAL_MIN = 15;             // under this much grace left, the sheet says it's the last Pay later
  // { payLater, days: {date: extra blocks from Pay later}, fullTestPasses, interestAt,
  //   pending: {sid, day, n} answers in the open session, abandoned: {date: answers in sessions left unsaved} }
  KEY.paywall = 'sat-app:paywall';

  // ---- the words. Edit freely: {n} Pay-later count, {left} minutes left, {price} the price line,
  // {free} questions a day, {date} the end of the pass ("Sat, Mar 6"), {skill} a skill name.
  const LIMIT_TEXT = {
    question: { title: 'That\'s today\'s {free} free questions', line: 'Free practice resets tomorrow. Timed sections count toward the {free}.' },
    fullTest: { title: 'You\'ve taken your free practice test', line: 'The free plan includes one full adaptive test, with its score range and mistake review.' },
    skill: { title: '{skill} is in the full report', line: 'The free plan covers drills for your {skills} weakest skills.' },
    info: { title: 'The Test-Date Pass', line: '' },
  };
  // One entry per Pay-later showing; the last entry repeats.
  const ASK = [
    'Conti\'s Review is free to try, and you can pay later.',
    'Back again. That\'s a good sign. A Test-Date Pass is {price} and covers everything until your test day.',
    'You\'ve used Pay later {n} times. Conti\'s Review is built by one person. If it\'s helping, the pass keeps it going.',
  ];
  const ASK_FINAL = 'Last Pay later. After this, the free limits apply until you get the pass.';
  const GRACE_LINE = 'Pay later stops after {hours} of practice. You have about {left} left.';
  const AFTER_TRIAL = {
    title: 'Your {hours} of extra practice are used',
    question: 'Free practice continues tomorrow ({free} questions a day), or get the pass for unlimited practice until {date}.',
    other: 'Free practice continues ({free} questions a day, your plan and your {skills} weakest skills), or get the pass for everything until {date}.',
  };
  const PASS_ADDS = ['Unlimited practice questions', 'Unlimited full adaptive tests', 'Every skill, with drills'];

  // ---- dates (device's local calendar day, like the plan)
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const isYmd = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const dayNum = s => { const [y, m, d] = s.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };
  const today = () => (window.Plan && typeof Plan.today === 'function' ? Plan.today() : ymd(new Date()));
  function fmtDate(s, opts) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, opts || { weekday: 'short', month: 'short', day: 'numeric' });
  }
  const esc = s => escapeHtml(String(s == null ? '' : s));
  const fill = (str, v) => String(str).replace(/\{(\w+)\}/g, (m, k) => (v[k] != null ? v[k] : m));
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  function fmtMinutes(min) {
    min = Math.max(0, Math.round(min));
    if (min < 60) return plural(min, 'minute');
    const h = Math.floor(min / 60), m = min % 60;
    return plural(h, 'hour') + (m ? ' ' + plural(m, 'minute') : '');
  }

  // ---- account
  function auth() { try { return JSON.parse(localStorage.getItem('sat-app:auth')) || null; } catch { return null; } }
  function ent() { const a = auth(); return a && a.token ? (a.entitlements || {}) : {}; }
  const passValid = p => !!(p && isYmd(p.until) && p.until >= today());

  const enabled = () => CFG.paywall === true;
  const hasPass = () => { const e = ent(); return !!e.earlyAccess || passValid(e.pass); };
  const active = () => enabled() && !hasPass();

  function status() {
    if (!enabled()) return { state: 'off' };
    const e = ent();
    if (passValid(e.pass)) return { state: 'pass', until: e.pass.until, daysLeft: dayNum(e.pass.until) - dayNum(today()) };
    if (e.earlyAccess) return { state: 'early' };
    if (e.pass && isYmd(e.pass.until)) return { state: 'expired', until: e.pass.until };
    return { state: 'free' };
  }

  // ---- stored state
  function state() {
    const s = load(KEY.paywall, {});
    s.payLater = Number(s.payLater) || 0;
    s.fullTestPasses = Number(s.fullTestPasses) || 0;
    const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    s.days = obj(s.days);
    s.abandoned = obj(s.abandoned);
    return s;
  }
  function saveState(s) {
    for (const k of ['days', 'abandoned']) {   // only recent days matter
      const keep = Object.keys(s[k]).sort().slice(-14);
      s[k] = Object.fromEntries(keep.map(d => [d, s[k][d]]));
    }
    save(KEY.paywall, s);
  }
  // Answers in a session that is left without saving never reach the log, so the open session's
  // count is kept here and moved to `abandoned` once that session is gone.
  function notePending(session) {
    if (!enabled() || !session || (session.mode !== 'practice' && session.mode !== 'endless') || session._pwLogged) return;
    const n = Object.keys(session._reviewed || {}).length;
    const s = state();
    if (s.pending && s.pending.sid === session.startedAt && s.pending.n === n) return;
    settlePending(s, session);
    s.pending = { sid: session.startedAt, day: today(), n };
    saveState(s);
  }
  function settlePending(s, session) {
    const p = s.pending;
    if (!p) return false;
    const live = session && !session._pwLogged && session.startedAt === p.sid;
    if (live) return false;
    if (p.n > 0) s.abandoned[p.day] = (Number(s.abandoned[p.day]) || 0) + p.n;
    delete s.pending;
    return true;
  }

  // ---- usage, from the question log (cached until a session finishes or a sync lands)
  let cache = null;
  function logStats() {
    const day = today();
    let size = 0;
    try { size = (localStorage.getItem(KEY.questionLog) || '').length; } catch {}
    if (cache && cache.day === day && cache.size === size) return cache;
    let todayCount = 0, sec = 0;
    for (const r of getQuestionLog()) {
      if (!r) continue;
      sec += Math.min(MAX_SEC_PER_ANSWER, Math.max(0, Number(r.sec) || 0));
      if (r.result === 'Skipped' || r.mode === 'Test_full') continue;
      if (ymd(new Date(r.t)) === day) todayCount += 1;
    }
    cache = { day, size, todayCount, sec };
    return cache;
  }
  // The session on screen isn't in the log until it finishes.
  function liveSession() {
    const s = typeof currentSession !== 'undefined' ? currentSession : null;
    if (!s || s._pwLogged || !Array.isArray(s.questions)) return { answered: 0, sec: 0 };
    let sec = 0;
    (s.times || []).forEach(ms => { sec += Math.min(MAX_SEC_PER_ANSWER, Math.max(0, (ms || 0) / 1000)); });
    if (s.kind === 'full') return { answered: 0, sec };
    const answered = s.mode === 'test'
      ? (s.answers || []).filter(a => a != null).length
      : Object.keys(s._reviewed || {}).length;
    return { answered, sec };
  }
  function usageToday() {
    const s = state();
    if (settlePending(s, typeof currentSession !== 'undefined' ? currentSession : null)) saveState(s);
    const used = logStats().todayCount + (Number(s.abandoned[today()]) || 0) + liveSession().answered;
    const extra = Number(s.days[today()]) || 0;
    const allowed = LIMITS.questionsPerDay * (1 + extra);
    return { used, free: LIMITS.questionsPerDay, allowed, left: Math.max(0, allowed - used), extra };
  }
  function trial() {
    const used = (logStats().sec + liveSession().sec) / 60;
    const left = Math.max(0, TRIAL_MIN - used);
    return { minutes: TRIAL_MIN, used, left, inGrace: left > 0 };
  }
  function fullTestsTaken() {
    const ids = new Set();
    (load(KEY.fullTests || 'sat-app:full-tests', []) || []).forEach(t => t && ids.add(String(t.id)));
    (getHistory() || []).forEach(h => { if (h && h.mode === 'test' && h.kind === 'full') ids.add(String(h.when)); });
    return ids.size;
  }
  // The free skills are the `skills` weakest ranked ones. Until that many are ranked, nothing is locked.
  function freeSkills() {
    const weak = typeof getWeakSkills === 'function' ? getWeakSkills(LIMITS.skills) : [];
    return weak.length >= LIMITS.skills ? new Set(weak.map(s => s.topic)) : null;
  }
  function skillLocked(topic, free) {
    if (!active()) return false;
    const set = free === undefined ? freeSkills() : free;
    return !!set && !set.has(topic);
  }

  // ---- the gate
  function blocked(kind, ctx) {
    if (kind === 'question') return usageToday().left <= 0;
    if (kind === 'fullTest') return fullTestsTaken() >= LIMITS.fullTests + state().fullTestPasses;
    if (kind === 'skill') return skillLocked(ctx.topic);
    return false;
  }
  function check(kind, ctx = {}) {
    if (!active() || !blocked(kind, ctx)) return true;
    if (sheetOpen()) return false;
    openSheet(kind, ctx);
    return false;
  }

  function payLater(kind, ctx) {
    const s = state();
    s.payLater += 1;
    if (kind === 'question') s.days[today()] = (Number(s.days[today()]) || 0) + 1;
    if (kind === 'fullTest') s.fullTestPasses += 1;
    saveState(s);
    if (typeof ctx.proceed === 'function') ctx.proceed();
    refreshAll();
  }

  // ---- prices and dates for the copy
  function priceInfo() {
    const full = CFG.passPrice ? String(CFG.passPrice) : null;
    const launchOn = CFG.launchPrice && (!isYmd(CFG.launchUntil) || today() <= CFG.launchUntil);
    if (!full && !launchOn) return { now: null, line: 'Price to be announced', short: 'price to be announced' };
    if (launchOn) {
      const until = isYmd(CFG.launchUntil) ? ' until ' + fmtDate(CFG.launchUntil, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
      return { now: String(CFG.launchPrice), line: 'Founding price' + until + (full ? ', then ' + full : ''),
        short: full ? `${full} (${CFG.launchPrice} founding price)` : String(CFG.launchPrice) };
    }
    return { now: full, line: 'Per test date', short: full };
  }
  function testDate() {
    const st = status();
    if (st.state === 'pass') return st.until;
    const p = window.Plan && typeof Plan.get === 'function' ? Plan.get() : null;
    return p && isYmd(p.testDate) && p.testDate >= today() ? p.testDate : null;
  }
  function vars(extra) {
    const t = trial(), d = testDate();
    return Object.assign({
      free: LIMITS.questionsPerDay, skills: LIMITS.skills, n: state().payLater,
      left: fmtMinutes(t.left), hours: fmtMinutes(TRIAL_MIN), price: priceInfo().short,
      date: d ? fmtDate(d) : 'your test day',
    }, extra);
  }
  function checkoutHref() {
    if (!CFG.checkoutUrl) return null;
    const a = auth();
    const u = new URL(CFG.checkoutUrl, location.href);
    if (a && a.email) u.searchParams.set('email', a.email);
    const d = testDate();
    if (d) u.searchParams.set('test_date', d);
    return u.href;
  }

  // ---- the sheet
  let dlg = null, current = null, ownHistory = false;
  const sheetOpen = () => !!(dlg && dlg.open);

  function buyBlock(compact) {
    const p = priceInfo();
    if (!CFG.checkoutUrl) {
      const noted = !!state().interestAt;
      return `<div class="pw-soon" role="status">
          <p><strong>Payments open soon.</strong> ${compact ? '' : 'There is nothing to pay yet.'}</p>
          ${noted ? '<p class="pw-noted">Noted on this device. The button appears here when payments open.</p>'
            : '<button type="button" class="btn-link pw-notify" data-pw="interest">Tell me when</button>'}
        </div>`;
    }
    const a = auth();
    if (!a || !a.token) {
      return `<button type="button" class="btn primary block pw-buy" data-pw="account">Log in to get the pass</button>
        <p class="pw-fine">The pass is saved to your account, so it works on every device.</p>`;
    }
    return `<a class="btn primary block pw-buy" data-pw="buy" href="${esc(checkoutHref())}" target="_blank" rel="noopener">Get the pass${p.now ? ' · ' + esc(p.now) : ''}</a>`;
  }

  function passCard() {
    const p = priceInfo(), d = testDate();
    return `<div class="pw-pass">
        <div class="pw-pass-top"><span class="pw-pass-name">Test-Date Pass</span>
          <span class="pw-price${p.now ? '' : ' is-tba'}">${esc(p.now || 'Price to be announced')}</span></div>
        ${p.now ? `<p class="pw-price-note">${esc(p.line)}</p>` : ''}
        <ul class="pw-adds">${PASS_ADDS.map(t => `<li><svg class="i s" aria-hidden="true"><use href="#i-check"/></svg>${esc(t)}</li>`).join('')}</ul>
        <p class="pw-valid">${d ? `Valid until the end of ${esc(fmtDate(d, { weekday: 'long', month: 'long', day: 'numeric' }))}, your test day.`
          : 'Valid until the end of your test day. Add the date in your plan.'} One payment, nothing renews.</p>
      </div>`;
  }

  function sheetHtml(kind, ctx) {
    const t = trial();
    const st = state();
    const grace = kind !== 'info' && t.inGrace && TRIAL_MIN > 0;
    const v = vars({ skill: ctx.skillName || 'This skill' });
    const lim = LIMIT_TEXT[kind] || LIMIT_TEXT.info;
    let title = fill(lim.title, v), lines = [];
    if (kind === 'info') {
      lines.push('Unlimited practice, full tests and every skill until your test day.');
    } else if (grace) {
      lines.push(fill(lim.line, v));
      const final = t.left < FINAL_MIN;
      lines.push(`<strong class="pw-ask">${esc(fill(final ? ASK_FINAL : ASK[Math.min(st.payLater, ASK.length - 1)], v))}</strong>`);
    } else {
      // "extra practice are used" only reads right to someone who used Pay later
      title = TRIAL_MIN > 0 && st.payLater > 0 ? fill(AFTER_TRIAL.title, v) : fill(lim.title, v);
      lines.push(fill(kind === 'question' ? AFTER_TRIAL.question : AFTER_TRIAL.other, v));
    }
    const showGraceLine = grace && st.payLater >= 1;
    const mid = !!ctx.mid;
    const leave = mid ? 'See today\'s results' : kind === 'info' ? 'Close' : 'Back to Home';
    return `<form method="dialog" class="pw-inner">
        <div class="pw-head">
          <svg class="pw-mark" aria-hidden="true"><use href="#i-sun"/></svg>
          <button type="button" class="pw-close" data-pw="close" aria-label="Close"><svg class="i"><use href="#i-x"/></svg></button>
        </div>
        <h2 id="pw-title">${esc(title)}</h2>
        <div id="pw-desc">${lines.map(l => `<p>${l.startsWith('<') ? l : esc(l)}</p>`).join('')}</div>
        ${showGraceLine ? `<p class="pw-grace"><svg class="i s" aria-hidden="true"><use href="#i-clock"/></svg><span>${esc(fill(GRACE_LINE, v))}</span></p>` : ''}
        ${passCard()}
        <div class="pw-actions">
          ${buyBlock(grace)}
          ${grace ? '<button type="button" class="btn block pw-later" data-pw="later">Pay later</button>'
            : `<button type="button" class="btn block pw-leave" data-pw="leave">${leave}</button>`}
        </div>
      </form>`;
  }

  function openSheet(kind, ctx = {}) {
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'paywall-sheet';
      dlg.className = 'pw-sheet';
      dlg.setAttribute('aria-labelledby', 'pw-title');
      dlg.setAttribute('aria-describedby', 'pw-desc');
      dlg.addEventListener('click', onClick);
      dlg.addEventListener('cancel', e => { e.preventDefault(); close('dismiss'); });   // Escape
      document.body.appendChild(dlg);
    }
    current = { kind, ctx };
    dlg.innerHTML = sheetHtml(kind, ctx);
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    document.body.classList.add('pw-open');
    // Android/browser back closes the sheet. With screens on the stack app.js's back guard does it
    // (handleBrowserBack closes any open dialog); on Home this pushes its own entry.
    if (typeof screenStack !== 'undefined' && screenStack.length <= 1) {
      try { history.pushState({ daybreakSheet: 1 }, ''); ownHistory = true; } catch { ownHistory = false; }
    }
    emit('paywall:shown', { kind });
  }

  let afterPop = null;
  function close(reason) {
    if (!current) return;
    const { kind, ctx } = current;
    current = null;
    if (dlg.open) dlg.close(); else dlg.removeAttribute('open');
    document.body.classList.remove('pw-open');
    const then = () => {
      if (reason === 'later') return payLater(kind, ctx);
      if (typeof ctx.onClose === 'function') ctx.onClose(reason);
      if (reason === 'leave' && !ctx.mid && kind !== 'info' && typeof screenStack !== 'undefined' && screenStack[screenStack.length - 1] !== 'screen-home') {
        screenStack.splice(1);
        go('screen-home', false);
      }
      if (reason === 'account') go('screen-account');
    };
    if (ownHistory && reason !== 'popstate') {
      // Take our history entry back off first; navigating before that popstate lands would be undone by it.
      ownHistory = false;
      afterPop = then;
      try { history.back(); } catch { afterPop = null; then(); return; }
      setTimeout(() => { if (afterPop === then) { afterPop = null; then(); } }, 500);
      return;
    }
    ownHistory = false;
    then();
  }

  function onClick(e) {
    if (e.target === dlg) { close('dismiss'); return; }   // backdrop
    const b = e.target.closest('[data-pw]');
    if (!b) return;
    const a = b.dataset.pw;
    if (a === 'buy') { emit('paywall:checkout', { kind: current && current.kind }); return; }   // the link opens checkout
    e.preventDefault();
    if (a === 'interest') {
      const s = state(); s.interestAt = Date.now(); saveState(s);
      b.outerHTML = '<p class="pw-noted">Noted on this device. The button appears here when payments open.</p>';
      return;
    }
    close(a === 'close' ? 'dismiss' : a);
  }

  window.addEventListener('popstate', () => {
    if (afterPop) { const f = afterPop; afterPop = null; f(); return; }
    if (ownHistory && sheetOpen()) { ownHistory = false; close('popstate'); }
  });

  // Ends a practice/Endless session at the limit, keeping only the questions answered.
  function endSessionAtLimit() {
    const s = typeof currentSession !== 'undefined' ? currentSession : null;
    if (!s || (s.mode !== 'practice' && s.mode !== 'endless')) return;
    if (s.mode === 'practice') {
      const idx = Object.keys(s._reviewed || {}).map(Number).sort((a, b) => a - b);
      if (!idx.length) { back(); return; }
      s.questions = idx.map(i => s.questions[i]);
      s.answers = idx.map(i => s.answers[i]);
      s.times = idx.map(i => s.times[i]);
      s.flagged = new Set();
      s._reviewed = Object.fromEntries(idx.map((_, j) => [j, true]));
      s.idx = s.questions.length - 1;
    }
    finishQuiz();
  }
  // In a practice/Endless session: called before moving to the next question.
  function checkNext(proceed) {
    const s = typeof currentSession !== 'undefined' ? currentSession : null;
    if (!s || (s.mode !== 'practice' && s.mode !== 'endless')) return true;
    return check('question', { mid: true, proceed, onClose: endSessionAtLimit });
  }

  // ---- soft indicators and status
  function usageLine() {
    if (!active()) return '';
    const u = usageToday(), t = trial();
    let text;
    if (u.used < u.free) text = `${u.used} of ${u.free} free questions today`;
    else if (u.left > 0 && t.inGrace) text = `${u.used} questions today, past the free ${u.free} with Pay later`;
    else if (t.inGrace) text = `Today's ${u.free} free questions are done. You can keep going with Pay later.`;
    else text = `Today's ${u.free} free questions are done. More tomorrow.`;
    const pctUsed = Math.min(100, Math.round(Math.min(u.used, u.free) / u.free * 100));
    return `<div class="pw-usage" role="status"><span>${esc(text)}</span>
      <span class="pw-meter" aria-hidden="true"><i style="width:${pctUsed}%"></i></span></div>`;
  }

  function statusHtml(where) {
    const st = status();
    if (st.state === 'off') return '';
    const pass = st.state === 'pass';
    if (where === 'home') {
      if (pass) {
        const d = st.daysLeft;
        return `<div class="pw-status is-pass"><svg class="i s" aria-hidden="true"><use href="#i-sun"/></svg>
          <span><strong>Test-Date Pass</strong> · active until ${esc(fmtDate(st.until))} · ${d === 0 ? 'last day' : plural(d, 'day') + ' left'}</span></div>`;
      }
      if (st.state === 'early') return '';
      const ended = st.state === 'expired' ? `<p class="pw-status-note">Your pass ended after ${esc(fmtDate(st.until))}. The free limits apply again.</p>` : '';
      return `<div class="pw-status">${usageLine()}<button type="button" class="btn-link pw-see" data-pw-open="info">See the pass</button></div>${ended}`;
    }
    // account
    if (pass) {
      const d = st.daysLeft;
      return `<div class="pw-acct is-pass">
          <p class="db-label">Your plan</p>
          <p class="pw-acct-title">Test-Date Pass</p>
          <p>Active until the end of ${esc(fmtDate(st.until, { weekday: 'long', month: 'long', day: 'numeric' }))} · ${d === 0 ? 'last day' : plural(d, 'day') + ' left'}.</p>
          <p class="muted small">Unlimited practice, full tests and every skill until then. After your test day the account goes back to the free plan; nothing renews and nothing is charged.</p>
        </div>`;
    }
    if (st.state === 'early') {
      return `<div class="pw-acct"><p class="db-label">Your plan</p><p class="pw-acct-title">Early access</p>
        <p class="muted small">Every feature is unlocked on this account while early access lasts.</p></div>`;
    }
    const u = usageToday(), t = trial();
    return `<div class="pw-acct">
        <p class="db-label">Your plan</p>
        <p class="pw-acct-title">Free</p>
        ${st.state === 'expired' ? `<p>Your pass ended after ${esc(fmtDate(st.until))}. Thanks for using it. You're on the free plan again.</p>` : ''}
        <p class="muted small">${u.free} questions a day (${Math.min(u.used, 9999)} today), ${plural(LIMITS.fullTests, 'full practice test')}, drills for your ${LIMITS.skills} weakest skills, and the countdown plan.${t.inGrace && TRIAL_MIN ? ` Pay later is available for about ${esc(fmtMinutes(t.left))} more of practice.` : ''}</p>
        <button type="button" class="btn" data-pw-open="info">See the Test-Date Pass</button>
      </div>`;
  }

  function renderHome() {
    const el = document.getElementById('home-pass-card');
    if (el) el.innerHTML = statusHtml('home');
  }
  function renderSetupLines() {
    ['screen-practice-setup', 'screen-endless-setup', 'screen-test-setup'].forEach(id => {
      const scr = document.getElementById(id);
      if (!scr) return;
      let slot = scr.querySelector('.pw-usage-slot');
      if (!slot) {
        slot = document.createElement('div');
        slot.className = 'pw-usage-slot';
        const intro = scr.querySelector(':scope > p.muted');
        if (intro) intro.after(slot); else scr.prepend(slot);
      }
      slot.innerHTML = usageLine();
    });
  }
  function refreshAll() {
    renderHome();
    renderSetupLines();
    emit('paywall:changed', {});
  }

  document.addEventListener('click', e => {
    const b = e.target.closest('[data-pw-open]');
    if (!b) return;
    e.preventDefault();
    openSheet(b.dataset.pwOpen || 'info', {});
  });

  on('home:refresh', renderHome);
  on('screen:shown', id => { if (/setup$/.test(id)) renderSetupLines(); });
  on('session:finished', ({ session } = {}) => {
    if (session) session._pwLogged = true;
    const s = state();
    if (s.pending && session && s.pending.sid === session.startedAt) { delete s.pending; saveState(s); }
    cache = null;
    renderHome();
  });
  on('question:rendered', ({ session } = {}) => notePending(session));
  on('sync:applied', () => { cache = null; refreshAll(); });
  on('auth:changed', refreshAll);
  on('questions:loaded', refreshAll);

  window.Paywall = {
    enabled, hasPass, active, check, checkNext, usageToday, trial, status, skillLocked, freeSkills,
    fullTestsTaken, open: (kind = 'info', ctx = {}) => openSheet(kind, ctx), close: () => close('dismiss'),
    statusHtml, usageLine, limits: () => ({ ...LIMITS }), price: priceInfo, isOpen: sheetOpen,
    _copy: { LIMIT_TEXT, ASK, ASK_FINAL, GRACE_LINE, AFTER_TRIAL },
  };
})();
