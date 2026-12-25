// v2 feature module: countdown plan (issue 3). See docs/V2_ARCHITECTURE.md.
// Owns #home-plan-card, #screen-onboarding and #screen-plan.
//
// Storage:
//   sat-app:plan           { v, testDate, booked, target, minutes, startDate, createdAt }  (or { v, skipped: true })
//   sat-app:plan-progress  { days: { 'YYYY-MM-DD': { done, test, answered, correct, total } },
//                            sets: { 'YYYY-MM-DD': { key, ids, mix } }, focus: { week, skills }, checklist: {} }
// `testDate` is the key a future per-test-date paywall can use (window.Plan.get().testDate).
// "Today" is the device's local calendar day; set window.PLAN_TODAY = 'YYYY-MM-DD' to simulate another day.
'use strict';

(function () {
  KEY.plan = 'sat-app:plan';
  KEY.planProgress = 'sat-app:plan-progress';

  const SEC_PER_Q = { rw: 71, math: 95 };
  const MINUTE_OPTIONS = [15, 30, 45, 60];
  const TARGETS = [
    { v: 1200, label: '1200', sub: 'About top 25%' },
    { v: 1300, label: '1300', sub: 'About top 15%' },
    { v: 1400, label: '1400', sub: 'About top 6%' },
    { v: 1500, label: '1500+', sub: 'About top 2%' },
  ];
  const UNBOOKED_DAYS = 56;
  const MAX_DAYS_OUT = 548;      // the date pickers' max; typed dates past it are refused too
  const TAPER_DAYS = 3;          // lighter review on the 3 days before the rest day
  const DONE_SHARE = 0.6;        // a plan set counts as done once 60% of it is answered
  const PHASES = {
    diagnose: { name: 'Diagnose', desc: 'Broad coverage of every skill so we can find your weak spots.' },
    focus:    { name: 'Focus',    desc: 'Most of each set drills the skills that cost you the most points.' },
    sharpen:  { name: 'Sharpen',  desc: 'Harder mixed sets to lock in gains and build test pacing.' },
    taper:    { name: 'Taper',    desc: 'Shorter sets: review past mistakes and keep everything fresh. No cramming.' },
    rest:     { name: 'Rest',     desc: 'No new practice. Get your things ready and sleep early.' },
    testday:  { name: 'Test day', desc: 'You are ready. Good luck!' },
    past:     { name: 'Done',     desc: 'Your test date has passed.' },
  };
  // share of each section's questions given to [review of missed questions, weak skills]; the rest covers other skills
  const MIX = { diagnose: [0.1, 0.2], focus: [0.2, 0.55], sharpen: [0.2, 0.4], taper: [0.45, 0.3] };
  const DIFF_BY_TARGET = { 1200: [3, 2, 1], 1300: [2, 3, 1.5], 1400: [1, 3, 2], 1500: [0.6, 2, 3] };

  // ---------- dates: local calendar days as 'YYYY-MM-DD' ----------
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const isYmd = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const dayNum = s => { const [y, m, d] = s.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };
  const fromNum = n => { const d = new Date(n * 864e5); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); };
  const addDays = (s, n) => fromNum(dayNum(s) + n);
  const diffDays = (a, b) => dayNum(b) - dayNum(a);
  const weekday = s => new Date(dayNum(s) * 864e5).getUTCDay(); // 0 Sun … 6 Sat
  const monday = s => addDays(s, -((weekday(s) + 6) % 7));
  function today() { return isYmd(window.PLAN_TODAY) ? window.PLAN_TODAY : ymd(new Date()); }
  function fmtDate(s, opts) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, opts || { weekday: 'short', month: 'short', day: 'numeric' });
  }
  const fmtLong = s => fmtDate(s, { weekday: 'long', month: 'long', day: 'numeric' });
  function defaultUnbookedDate(t = today()) {
    let d = addDays(t, UNBOOKED_DAYS);
    while (weekday(d) !== 6) d = addDays(d, 1); // SATs are on Saturdays
    return d;
  }
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const niceSkill = t => { const n = skillName(t); return n.charAt(0).toUpperCase() + n.slice(1); };

  // ---------- storage ----------
  function getPlan() { const p = load(KEY.plan, null); return p && typeof p === 'object' ? p : null; }
  function hasPlan(p = getPlan()) { return !!(p && isYmd(p.testDate) && isYmd(p.startDate)); }
  function savePlan(p) { save(KEY.plan, p); }
  function getProgress() {
    const p = load(KEY.planProgress, {});
    const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    p.days = obj(p.days); p.sets = obj(p.sets); p.checklist = obj(p.checklist);
    return p;
  }
  function saveProgress(p) { save(KEY.planProgress, p); }
  function newPlan({ testDate, booked, target, minutes }) {
    const t = today();
    return { v: 1, testDate, booked: !!booked, target: Number(target) || 1300, minutes: Number(minutes) || 30, startDate: t, createdAt: t };
  }

  // ---------- plan model ----------
  function setSize(minutes) {
    const n = Math.max(4, Math.round(minutes * 60 / ((SEC_PER_Q.rw + SEC_PER_Q.math) / 2)));
    const rw = Math.ceil(n / 2);
    return { total: n, rw, math: n - rw };
  }
  function phaseBounds(total) {
    const W = total - (TAPER_DAYS + 1);              // last study day before taper
    const diag = W > 0 ? Math.max(2, Math.min(7, Math.round(W * 0.2))) : 0;
    const sharp = W >= 21 ? Math.round(W * 0.2) : 0;
    return { W, diag: Math.min(diag, Math.max(W, 0)), sharp };
  }
  function planInfo(plan, date = today()) {
    const total = Math.max(1, diffDays(plan.startDate, plan.testDate)); // study days before the test
    const left = diffDays(date, plan.testDate);
    const dayIdx = diffDays(plan.startDate, date) + 1;
    let phase;
    if (left < 0) phase = 'past';
    else if (left === 0) phase = 'testday';
    else if (left === 1) phase = 'rest';
    else if (left <= TAPER_DAYS + 1) phase = 'taper';
    else {
      const { W, diag, sharp } = phaseBounds(total);
      phase = dayIdx <= diag ? 'diagnose' : (sharp && dayIdx > W - sharp) ? 'sharpen' : 'focus';
    }
    const study = ['diagnose', 'focus', 'sharpen', 'taper'].includes(phase);
    const practiceTest = ['diagnose', 'focus', 'sharpen'].includes(phase) && weekday(date) === 6;
    const minutes = phase === 'taper' ? Math.max(10, Math.round(plan.minutes / 2)) : plan.minutes;
    const size = study ? setSize(minutes) : { total: 0, rw: 0, math: 0 };
    return { date, total, left, dayIdx: Math.min(Math.max(dayIdx, 1), total), phase, study, practiceTest, minutes, size };
  }
  function countPracticeTests(plan) {
    let n = 0;
    for (let d = today(); d < plan.testDate; d = addDays(d, 1)) if (planInfo(plan, d).practiceTest) n++;
    return n;
  }

  // ---------- learner model (one pass over the question log) ----------
  function learnerModel() {
    const log = getQuestionLog();
    const ids = new Map();      // id -> { last, lastT, section }
    const topics = new Map();   // topic -> { topic, section, attempts, misses, lastT, recent: [] }
    const days = new Map();     // 'YYYY-MM-DD' -> { answered, correct }
    for (const r of log) {
      if (!r || !r.id) continue;
      const t = Number(r.t) || 0;
      const miss = r.result !== 'Correct';
      const prev = ids.get(r.id);
      if (!prev || t >= prev.lastT) ids.set(r.id, { last: r.result, lastT: t, section: r.section });
      if (r.topic) {
        let ts = topics.get(r.topic);
        if (!ts) topics.set(r.topic, ts = { topic: r.topic, section: r.section, attempts: 0, misses: 0, lastT: 0, recent: [] });
        ts.attempts++; if (miss) ts.misses++;
        ts.lastT = Math.max(ts.lastT, t);
        ts.recent.push(miss ? 1 : 0); if (ts.recent.length > 20) ts.recent.shift();
      }
      if (r.result !== 'Skipped') {
        const day = ymd(new Date(t));
        const dc = days.get(day) || { answered: 0, correct: 0 };
        dc.answered++; if (!miss) dc.correct++;
        days.set(day, dc);
      }
    }
    // weakness score: smoothed recent miss rate (prior 35% over 3 pseudo-attempts)
    topics.forEach(ts => {
      const n = ts.recent.length, m = ts.recent.reduce((a, b) => a + b, 0);
      ts.missRate = ts.attempts ? ts.misses / ts.attempts : 0;
      ts.score = (m + 0.35 * 3) / (n + 3);
    });
    // prefer the shared stats from js/insights.js when it is loaded
    if (typeof getSkillStats === 'function') {
      try {
        const ext = getSkillStats();
        if (Array.isArray(ext)) ext.forEach(s => {
          if (!s || !s.topic) return;
          const ts = topics.get(s.topic) || { topic: s.topic, section: s.section, lastT: 0, recent: [] };
          ts.attempts = Number(s.attempts) || 0;
          ts.missRate = Number(s.missRate) || 0;
          const rate = s.recentMissRate != null ? Number(s.recentMissRate) : ts.missRate;
          ts.score = (rate * ts.attempts + 0.35 * 3) / (ts.attempts + 3);
          topics.set(s.topic, ts);
        });
      } catch (e) { console.warn('[plan] getSkillStats failed', e); }
    }
    return { ids, topics, days };
  }

  // topic -> { section, qs } for the loaded bank (rebuilt when the bank changes)
  let _index = null, _indexFor = null;
  function bankIndex() {
    if (_index && _indexFor === allQuestions) return _index;
    const topics = new Map(), bySection = { rw: [], math: [] };
    allQuestions.forEach(q => {
      if (!q || !q.id || !q.topic || !bySection[q.section]) return;
      let e = topics.get(q.topic);
      if (!e) { topics.set(q.topic, e = { section: q.section, qs: [] }); bySection[q.section].push(q.topic); }
      e.qs.push(q);
    });
    _index = { topics, bySection }; _indexFor = allQuestions;
    return _index;
  }

  function weakTopics(model, section, n) {
    const idx = bankIndex();
    let list = null;
    if (typeof getWeakSkills === 'function') {
      try {
        const ext = getWeakSkills(12);
        if (Array.isArray(ext)) list = ext.filter(s => s && s.section === section && idx.topics.has(s.topic)).map(s => s.topic);
      } catch (e) { console.warn('[plan] getWeakSkills failed', e); }
    }
    if (!list) {
      list = [...model.topics.values()]
        .filter(t => t.section === section && t.attempts >= 3 && t.score > 0.3 && idx.topics.has(t.topic))
        .sort((a, b) => b.score - a.score).map(t => t.topic);
    }
    return list.slice(0, n);
  }

  // Focus skills for the current week (2 per section), fixed once computed for that week.
  function weekFocus(model, date = today()) {
    const week = monday(date);
    const prog = getProgress();
    const idx = bankIndex();
    if (prog.focus && prog.focus.week === week && prog.focus.skills && prog.focus.skills.length) {
      const kept = prog.focus.skills.filter(t => idx.topics.has(t));
      if (kept.length) return kept;
    }
    if (!allQuestions.length) return [];
    const skills = [...weakTopics(model, 'rw', 2), ...weakTopics(model, 'math', 2)];
    if (skills.length) { prog.focus = { week, skills }; saveProgress(prog); }
    return skills;
  }

  // ---------- daily set generator ----------
  function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function weightedPick(items, weightOf, rng) {
    let tot = 0; for (const it of items) tot += weightOf(it);
    if (tot <= 0) return null;
    let r = rng() * tot;
    for (const it of items) { r -= weightOf(it); if (r <= 0) return it; }
    return items[items.length - 1];
  }
  function diffWeights(target, phase) {
    let w = (DIFF_BY_TARGET[target] || DIFF_BY_TARGET[1300]).slice();
    if (phase === 'diagnose') w = [1, 1, 1];
    if (phase === 'sharpen') w = [w[0] * 0.5, w[1], w[2] * 1.6];
    if (phase === 'taper') w = [1, 2, 1];
    return w;
  }
  const setKey = (plan, info) => [info.phase, info.size.total, plan.target, allQuestions.length].join('|');

  function generateSet(plan, info, model) {
    const date = info.date;
    const rng = mulberry32(hashStr(date + '|' + plan.testDate + '|' + plan.target));
    const idx = bankIndex();
    const seen = getSeenIds(), mastered = getMasteredIds();
    const [yy, mm, dd] = date.split('-').map(Number);
    const startToday = new Date(yy, mm - 1, dd).getTime();   // local midnight
    const answeredToday = new Set();
    model.ids.forEach((v, id) => { if (v.lastT >= startToday) answeredToday.add(id); });
    const used = new Set();
    const dw = diffWeights(plan.target, info.phase);
    const [reviewShare, weakShare] = MIX[info.phase] || MIX.focus;
    const focus = weekFocus(model, date);
    const out = [], mix = { review: 0, weak: 0, cover: 0 };

    function pickFromTopic(topic) {
      const e = idx.topics.get(topic); if (!e) return null;
      const cands = e.qs.filter(q => !used.has(q.id) && !answeredToday.has(q.id));
      const q = weightedPick(cands, c => (!seen.has(c.id) ? 4 : !mastered.has(c.id) ? 2 : 0.4) * (dw[(c.difficulty || 2) - 1] || 1), rng);
      if (q) used.add(q.id);
      return q;
    }

    ['rw', 'math'].forEach(sec => {
      const n = info.size[sec];
      const topics = idx.bySection[sec];
      if (!n || !topics.length) return;
      const part = [];
      // 1) spaced review: questions whose latest attempt was wrong/skipped, before today, oldest first
      const due = [];
      model.ids.forEach((v, id) => {
        if (v.last !== 'Correct' && v.lastT < startToday && !used.has(id)) {
          const q = questionById.get(id);
          if (q && q.section === sec) due.push([q, v.lastT]);
        }
      });
      due.sort((a, b) => a[1] - b[1]);
      const reviewN = Math.min(due.length, Math.round(n * reviewShare));
      for (let i = 0; i < reviewN; i++) { used.add(due[i][0].id); part.push(due[i][0]); mix.review++; }
      // 2) weak skills: this week's focus first, then the current weakest, weighted by weakness
      const weakN = Math.round(n * weakShare) + (Math.round(n * reviewShare) - reviewN);
      let weak = [...new Set([...focus.filter(t => idx.topics.get(t)?.section === sec), ...weakTopics(model, sec, 3)])];
      const wScore = t => (model.topics.get(t)?.score || 0.3) + (focus.includes(t) ? 0.15 : 0);
      const cap = Math.max(3, Math.ceil(n * 0.35));   // no single skill takes over a section
      const inPart = t => part.reduce((k, q) => k + (q.topic === t), 0);
      for (let i = 0; i < weakN && weak.length; ) {
        const t = weightedPick(weak, wScore, rng);
        const q = inPart(t) < cap ? pickFromTopic(t) : null;
        if (q) { part.push(q); mix.weak++; i++; } else weak = weak.filter(x => x !== t);
      }
      // 3) coverage: least-recently-practiced skills first (never practiced = first), round robin
      let cover = topics.map(t => [t, model.topics.get(t)?.lastT || 0, rng()])
        .sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(x => x[0]);
      while (part.length < n && cover.length) {
        const next = [];   // topics that still had questions this round
        for (const t of cover) {
          if (part.length >= n) break;
          const q = pickFromTopic(t);
          if (q) { part.push(q); mix.cover++; next.push(t); }
        }
        cover = next;
      }
      // seeded shuffle within the section (R&W first, then Math, like the real test)
      for (let i = part.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [part[i], part[j]] = [part[j], part[i]]; }
      out.push(...part);
    });
    return { ids: out.map(q => q.id), mix };
  }

  // Today's set, generated once per calendar day and cached so it is stable across reloads.
  function getDailySet(date = today()) {
    const plan = getPlan();
    if (!hasPlan(plan) || !allQuestions.length) return null;
    const info = planInfo(plan, date);
    if (!info.study) return null;
    const prog = getProgress();
    const key = setKey(plan, info);
    const cached = prog.sets[date];
    if (cached && cached.key === key) {
      const qs = cached.ids.map(id => questionById.get(id)).filter(Boolean);
      if (qs.length && qs.length >= cached.ids.length * 0.8) return { info, questions: qs, mix: cached.mix };
    }
    const gen = generateSet(plan, info, learnerModel());
    const fresh = getProgress(); // re-read: generateSet may have saved this week's focus
    fresh.sets = { [date]: { key, ids: gen.ids, mix: gen.mix } }; // keep only today's
    saveProgress(fresh);
    return { info, questions: gen.ids.map(id => questionById.get(id)), mix: gen.mix };
  }

  function startDailySet() {
    if (window.Paywall && !Paywall.check('question', { proceed: startDailySet })) return;   // js/paywall.js
    const set = getDailySet();
    if (!set || !set.questions.length) { notify('Questions are still loading. Try again in a moment.'); return; }
    const { info } = set;
    const label = (info.phase === 'taper' ? 'Review set' : "Today's set") + ` · Day ${info.dayIdx} of ${info.total}`;
    const s = startQuestionSet(set.questions, { label, source: 'plan' });
    if (s) s.planDate = info.date;
  }

  // ---------- progress ----------
  function dayRecord(date, plan, prog, model) {
    const info = planInfo(plan, date);
    const rec = prog.days[date] || {};
    const count = (model.days.get(date) || {}).answered || 0;
    const done = !!(rec.done || rec.test || (info.size.total && count >= info.size.total));
    return { info, rec, count, done };
  }
  function dayStatus(date, plan, prog, model) {
    const t = today();
    const { info, count, done } = dayRecord(date, plan, prog, model);
    if (info.phase === 'testday') return 'testday';
    if (date > t) return 'future';
    if (done) return 'done';
    if (date === t) return 'today';
    if (!info.study) return 'rest';
    return count > 0 ? 'partial' : 'missed';
  }
  function summary(plan, prog, model) {
    const t = today();
    const end = t < plan.testDate ? t : addDays(plan.testDate, -1);
    let daysPlanned = 0, daysDone = 0, qPlanned = 0, qDone = 0, correct = 0, tests = 0;
    for (let d = plan.startDate; d <= end; d = addDays(d, 1)) {
      const r = dayRecord(d, plan, prog, model);
      const dc = model.days.get(d) || { answered: 0, correct: 0 };
      qDone += dc.answered; correct += dc.correct;
      if (r.rec.test) tests++;
      if (!r.info.study) continue;
      if (d === t && !r.done) { qPlanned += r.info.size.total; continue; } // today not over yet
      daysPlanned++; qPlanned += r.info.size.total;
      if (r.done) daysDone++;
    }
    return { daysPlanned, daysDone, qPlanned, qDone, accuracy: qDone ? Math.round(correct / qDone * 100) : null, tests };
  }

  on('session:finished', ({ session, rows } = {}) => {
    const plan = getPlan();
    if (!hasPlan(plan) || !session) return;
    const prog = getProgress();
    const list = rows || [];
    if (session.source === 'plan') {
      const date = session.planDate || today();
      const answered = list.filter(r => r.result !== 'Skipped').length;
      const correct = list.filter(r => r.result === 'Correct').length;
      const rec = prog.days[date] || {};
      const size = session.setSize || list.length;   // a set left early lists only its answered questions
      const done = rec.done || answered >= Math.ceil(size * DONE_SHARE);
      prog.days[date] = { ...rec, done, answered: (rec.answered || 0) + answered, correct: (rec.correct || 0) + correct, total: size };
      saveProgress(prog);
      const info = planInfo(plan, date);
      if (done) toast(`✓ Day ${info.dayIdx} complete · ${plural(Math.max(info.left - 1, 0), 'day')} to go`);
      else toast(`Saved. Answer ${Math.ceil(size * DONE_SHARE)} of ${size} to complete today.`);
    } else if (session.mode === 'test' && session.kind === 'full') {
      const d = today();
      prog.days[d] = { ...(prog.days[d] || {}), test: true };
      saveProgress(prog);
      toast('✓ Practice test logged in your plan');
    }
  });

  let _toastTimer = null;
  function toast(msg) {
    if (typeof notify === 'function') { notify(msg); return; }
    let el = document.getElementById('plan-toast');
    if (!el) { el = document.createElement('div'); el.id = 'plan-toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => el.classList.remove('show'), 3800);
  }

  // ---------- navigation helpers ----------
  function openTestDayCheatsheet() {
    if (typeof renderCheatsheets !== 'function') return;
    renderCheatsheets(); go('screen-cheatsheets');
    if (typeof CHEATSHEETS !== 'undefined' && CHEATSHEETS.some(c => c.id === 'testday')) openCheatsheet('testday');
  }
  function openPlan(opts = {}) {
    _planOpts = opts;
    go('screen-plan');
  }
  let _planOpts = {};

  function minutesLabel(m) { return m >= 60 ? (m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60} hr`) : `${m} min`; }
  const ICON_CHECK = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
  const ICON_CAL = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="16.5" rx="3"/><line x1="3" y1="9.5" x2="21" y2="9.5"/><line x1="8" y1="2.5" x2="8" y2="6.5"/><line x1="16" y1="2.5" x2="16" y2="6.5"/></svg>';

  // ---------- home card ----------
  // The countdown card is the one sky on Home: the sun sits on the horizon on day 1 and rises a
  // little each day until it clears the horizon on test day. --sun-y is how far it has risen
  // (a share of its own height); the rise itself is animated in plan.css.
  // The sun rises once per visit. A re-render during the rise continues it (negative delay)
  // instead of restarting it; after that the sun is simply drawn at today's height.
  let _riseStart = null;
  function sunDelay() {
    const home = document.getElementById('screen-home');
    if (!home || home.hidden) return 0;
    const now = performance.now();
    if (_riseStart == null) _riseStart = now;
    return -Math.round(now - _riseStart);
  }
  const ARROW = '<span class="knob" aria-hidden="true"><svg class="i s"><use href="#i-right"/></svg></span>';
  function dawnCard({ title, date, body, action, rise, done, phase }) {
    return `
      <div class="bezel">
        <section class="dawn plan-card${done ? ' is-done' : ''}" data-plan="open-card" aria-label="Your SAT countdown">
          <div class="dawn-top">
            <div class="dawn-sun" aria-hidden="true" style="--sun-y:${(-rise * 100).toFixed(1)}%;animation-delay:${sunDelay()}ms"></div>
            <div class="dawn-head">
              <h3 class="dawn-title">${title}</h3>
              ${phase ? `<button type="button" class="dawn-phase" data-plan="open" aria-label="Open your plan: ${escapeHtml(phase)} phase">${escapeHtml(phase)}<svg class="i s" aria-hidden="true"><use href="#i-right"/></svg></button>` : ''}
            </div>
            ${date ? `<div class="dawn-date">${date}</div>` : ''}
          </div>
          <div class="dawn-bottom">
            ${body}
            ${action}
          </div>
        </section>
      </div>`;
  }
  function renderHomeCard() {
    const el = document.getElementById('home-plan-card');
    if (!el) return;
    const sub = document.getElementById('home-sub');
    const plan = getPlan();
    if (!hasPlan(plan)) {
      el.innerHTML = dawnCard({
        title: 'When is your SAT?',
        date: '',
        body: `<p class="dawn-set">Add your test date and each day gets a set sized to the time you have left.</p>`,
        action: `<button class="btn sunbtn block" data-plan="onboard">Set up my plan${ARROW}</button>`,
        rise: 0.18,
      });
      return;
    }
    const info = planInfo(plan);
    const prog = getProgress();
    const model = learnerModel();
    const { done, count } = dayRecord(info.date, plan, prog, model);
    const progress = Math.min(1, Math.max(0, ((info.dayIdx - 1) + (done ? 1 : 0)) / info.total));
    // 0.22 of the sun shows on day 1, 0.9 the day before the test, all of it on test day.
    const rise = info.phase === 'testday' || info.phase === 'past' ? 1.12 : 0.22 + 0.68 * progress;
    if (sub) sub.textContent = info.phase === 'past' || info.phase === 'testday' ? 'Practice for the SAT® exam' : `Day ${info.dayIdx} of your ${info.total}-day plan`;
    const title = info.left > 1 ? `${info.left} days to<br>your SAT`
      : info.left === 1 ? 'Your SAT is<br>tomorrow' : info.left === 0 ? 'Test day<br>is here' : 'Your SAT date<br>has passed';
    const date = escapeHtml(fmtLong(plan.testDate)) + (plan.booked ? '' : ' · not booked yet');
    let body = '', action = '';
    if (info.phase === 'past') {
      body = `<p class="dawn-set">How did it go? Set your next test date to get a new plan.</p>`;
      action = `<button class="btn sunbtn block" data-plan="edit">Set a new date${ARROW}</button>`;
    } else if (info.phase === 'testday') {
      body = `<p class="dawn-set">Good luck today. Pace yourself, and skip and come back when a question sticks.</p>`;
      action = `<button class="btn onsky block" data-plan="open">Test-day reminders</button>`;
    } else if (info.phase === 'rest') {
      body = `<p class="dawn-set">Rest day. No new practice: pack your bag and sleep early.</p>`;
      action = `<button class="btn sunbtn block" data-plan="open">Open the checklist${ARROW}</button>`;
    } else if (done) {
      const rec = prog.days[info.date] || {};
      const acc = rec.done && rec.answered ? `, ${Math.round((rec.correct || 0) / rec.answered * 100)}% correct` : '';
      body = `<p class="dawn-set dawn-done"><svg class="i s" aria-hidden="true"><use href="#i-check"/></svg><span>${info.practiceTest && rec.test && !rec.done ? 'Practice test done' : "Today's set is done"}${acc}. See you tomorrow.</span></p>`;
      action = `<button class="btn onsky block" data-plan="open">View your plan</button>`;
    } else if (info.practiceTest && window.Paywall && Paywall.active() && Paywall.fullTestsTaken() >= Paywall.limits().fullTests) {
      // free plan with its one full test used: point to the free official tests instead of a locked button
      body = `<p class="dawn-set"><b>Practice test day.</b> Your free Conti's Review test is used. A free official test in Bluebook works just as well, or do today's set (${info.size.total} questions).</p>`;
      action = `<button class="btn sunbtn block" data-plan="start">${count ? "Continue today's set" : "Start today's set"}${ARROW}</button>`;
    } else if (info.practiceTest) {
      body = `<p class="dawn-set"><b>Practice test day.</b> A full timed test takes about 2 h 15 min. Short on time? <button type="button" class="dawn-link" data-plan="start">Do today's set</button> instead (${info.size.total} questions).</p>`;
      action = `<button class="btn sunbtn block" data-plan="test">Start the practice test${ARROW}</button>`;
    } else {
      const so = count ? `, ${count} answered so far` : '';
      body = `<p class="dawn-set">${info.phase === 'taper' ? 'Light review' : "Today's set"}: <b>${info.size.total} questions</b>, about ${info.minutes} min${so}</p>`;
      action = `<button class="btn sunbtn block" data-plan="start">${count ? "Continue today's set" : "Start today's set"}${ARROW}</button>`;
    }
    el.innerHTML = dawnCard({ title, date, body, action, rise, done, phase: PHASES[info.phase].name });
  }

  // ---------- onboarding ----------
  let ob = null, _obRenderedStep = 0;
  function showOnboarding() {
    const t = today();
    ob = { step: 1, testDate: '', booked: true, target: 1300, minutes: 30, minDate: addDays(t, 1) };
    _obRenderedStep = 0;
    go('screen-onboarding', false);
    renderOnboarding();
  }
  function obDots() { return `<div class="ob-dots" aria-label="Step ${ob.step} of 3">${[1, 2, 3].map(i => `<i class="${i <= ob.step ? 'on' : ''}"></i>`).join('')}</div>`; }
  function renderOnboarding() {
    const el = document.getElementById('screen-onboarding');
    if (!el || !ob) return;
    const t = today();
    let body = '', next = 'Continue', canNext = true;
    if (ob.step === 1) {
      canNext = !!ob.testDate;
      body = `
        <svg class="ob-mark" aria-hidden="true"><use href="#mark"/></svg>
        <h2 class="ob-title">When is your SAT?</h2>
        <p class="ob-sub">We'll build a day-by-day plan that ends on test day.</p>
        <label class="field ob-date-field"><span>Test date</span>
          <input type="date" id="ob-date" min="${ob.minDate}" max="${addDays(t, MAX_DAYS_OUT)}" value="${ob.testDate}" ${ob.booked ? '' : 'disabled'}>
        </label>
        <button type="button" class="ob-toggle${ob.booked ? '' : ' on'}" id="ob-unbooked" aria-pressed="${!ob.booked}">
          <span class="ob-check">${ICON_CHECK}</span>
          <span><strong>I haven't booked yet</strong><small>We'll plan for 8 weeks out. You can change it any time.</small></span>
        </button>
        ${ob.testDate ? `<p class="ob-note" id="ob-date-note">${diffDays(t, ob.testDate)} days to go · ${escapeHtml(fmtLong(ob.testDate))}</p>` : '<p class="ob-note" id="ob-date-note">&nbsp;</p>'}
        ${document.getElementById('screen-account') ? '<p class="ob-login">Used Conti\'s Review on another device? <button type="button" class="btn-link" id="ob-login">Log in</button> to bring your plan and progress back.</p>' : ''}`;
    } else if (ob.step === 2) {
      body = `
        <h2 class="ob-title">Set your goal</h2>
        <p class="ob-sub">We'll pitch question difficulty to match.</p>
        <div class="ob-label">Target score</div>
        <div class="ob-options ob-targets" role="radiogroup" aria-label="Target score">
          ${TARGETS.map(o => `<button type="button" role="radio" aria-checked="${ob.target === o.v}" class="ob-opt${ob.target === o.v ? ' on' : ''}" data-target="${o.v}"><strong>${o.label}</strong><small>${o.sub}</small></button>`).join('')}
        </div>
        <div class="ob-label">Time per day</div>
        <div class="ob-options ob-minutes" role="radiogroup" aria-label="Minutes per day">
          ${MINUTE_OPTIONS.map(m => `<button type="button" role="radio" aria-checked="${ob.minutes === m}" class="ob-opt${ob.minutes === m ? ' on' : ''}" data-minutes="${m}"><strong>${m} min</strong><small>~${setSize(m).total} questions</small></button>`).join('')}
        </div>`;
    } else {
      const plan = newPlan(ob);
      const info = planInfo(plan);
      const tests = countPracticeTests(plan);
      const parts = [plural(info.left, 'day'), `about ${info.size.total} questions a day`];
      if (tests > 1) parts.push('full practice test every Saturday');
      else if (tests === 1) parts.push('1 full practice test');
      next = 'Start my plan';
      body = `
        <div class="ob-summary">
          <div class="ob-big">${info.left}</div>
          <div class="ob-big-label">${info.left === 1 ? 'day' : 'days'} until your SAT</div>
          <div class="ob-big-date">${escapeHtml(fmtLong(plan.testDate))}${plan.booked ? '' : ' (target, not booked)'}</div>
        </div>
        <p class="ob-line">${parts.join(' · ')}</p>
        ${timelineHtml(plan, info)}
        <p class="ob-sub ob-small">Aiming for ${plan.target}${plan.target >= 1500 ? '+' : ''} with ${plan.minutes} minutes a day. Change any of this later from your plan.</p>`;
    }
    el.innerHTML = `
      <div class="ob">
        <div class="ob-top">
          <button type="button" class="ob-nav" id="ob-back" aria-label="Back" ${ob.step === 1 ? 'style="visibility:hidden"' : ''}><svg class="i" aria-hidden="true"><use href="#i-left"/></svg></button>
          ${obDots()}
          <button type="button" class="btn-link ob-skip" id="ob-skip">Skip</button>
        </div>
        <div class="ob-body${_obRenderedStep !== ob.step ? ' ob-enter' : ''}">${body}</div>
        <div class="ob-foot"><button type="button" class="btn primary big" id="ob-next" ${canNext ? '' : 'disabled'}>${next}</button></div>
      </div>`;
    _obRenderedStep = ob.step;
  }
  function onboardingClick(e) {
    const t = e.target.closest('button'); if (!t || !ob) return;
    if (t.id === 'ob-unbooked') {
      ob.booked = !ob.booked;
      if (!ob.booked) ob.testDate = defaultUnbookedDate();
      renderOnboarding();
    } else if (t.dataset.target) { ob.target = Number(t.dataset.target); renderOnboarding(); }
    else if (t.dataset.minutes) { ob.minutes = Number(t.dataset.minutes); renderOnboarding(); }
    else if (t.id === 'ob-back') { ob.step = Math.max(1, ob.step - 1); renderOnboarding(); }
    else if (t.id === 'ob-login') {
      // Don't save a plan yet: logging in restores the one from the account.
      go('screen-account');
    } else if (t.id === 'ob-skip') {
      savePlan({ v: 1, skipped: true, at: today() });
      ob = null; go('screen-home', false);
    } else if (t.id === 'ob-next') {
      if (ob.step === 1 && !ob.testDate) return;
      if (ob.step < 3) { ob.step++; renderOnboarding(); return; }
      savePlan(newPlan(ob));
      ob = null;
      go('screen-home', false);
    }
  }
  function onboardingInput(e) {
    if (e.target.id !== 'ob-date' || !ob) return;
    const v = e.target.value;
    const maxD = addDays(today(), MAX_DAYS_OUT);
    ob.testDate = isYmd(v) && v >= ob.minDate && v <= maxD ? v : '';
    const note = document.getElementById('ob-date-note');
    if (note) note.innerHTML = ob.testDate ? `${diffDays(today(), ob.testDate)} days to go · ${escapeHtml(fmtLong(ob.testDate))}`
      : !v ? '&nbsp;' : v > maxD ? 'Pick a date in the next 18 months.' : 'Pick a date after today.';
    document.getElementById('ob-next').disabled = !ob.testDate;
  }

  // ---------- plan screen ----------
  function timelineHtml(plan, info, withDesc) {
    const total = Math.max(1, diffDays(plan.startDate, plan.testDate));
    const { W, diag, sharp } = phaseBounds(total);
    const segs = [];
    const add = (key, from, to) => { if (to >= from) segs.push({ key, from, to }); };
    if (W > 0) { add('diagnose', 1, diag); add('focus', diag + 1, W - sharp); add('sharpen', W - sharp + 1, W); }
    add('taper', Math.max(1, total - TAPER_DAYS), total - 1);
    add('rest', total, total);
    segs.push({ key: 'testday', from: total + 1, to: total + 1 });
    const day = d => fmtDate(addDays(plan.startDate, d - 1), { month: 'short', day: 'numeric' });
    const when = sg => sg.from === sg.to ? day(sg.from) : `${day(sg.from)} – ${day(sg.to)}`;
    const len = sg => sg.to - sg.from + 1;
    const now = Math.min(info.dayIdx + (info.phase === 'testday' ? 1 : 0), total + 1);
    return `<div class="plan-timeline">
      <div class="tl-track" aria-hidden="true">${segs.map(sg => `<i class="tl-${sg.key}${info.phase === sg.key ? ' current' : ''}" style="flex-grow:${Math.max(len(sg), total / 40)}"></i>`).join('')}
        <b class="tl-now" style="left:${Math.min(100, (now - 0.5) / (total + 1) * 100)}%"></b></div>
      <ul class="tl-list">${segs.map(sg => `
        <li class="tl-${sg.key}${info.phase === sg.key ? ' current' : ''}">
          <span class="tl-dot"></span>
          <span class="tl-name">${PHASES[sg.key].name}${info.phase === sg.key ? ' <em>now</em>' : ''}</span>
          <span class="tl-when">${escapeHtml(when(sg))}${sg.key === 'testday' || sg.key === 'rest' ? '' : ` · ${plural(len(sg), 'day')}`}</span>
          ${withDesc && sg.key !== 'testday' ? `<span class="tl-desc">${escapeHtml(PHASES[sg.key].desc)}</span>` : ''}
        </li>`).join('')}</ul>
    </div>`;
  }

  function calendarHtml(plan, prog, model, showAll) {
    const t = today();
    const first = monday(plan.startDate);
    const last = plan.testDate;
    let from = first;
    if (!showAll) {
      from = addDays(monday(t), -7);
      if (from < first) from = first;
    }
    const weeks = [];
    for (let w = from; w <= last; w = addDays(w, 7)) weeks.push(w);
    const limited = !showAll && weeks.length > 6;
    const shown = limited ? weeks.slice(0, 6) : weeks;
    const hiddenBefore = !showAll && from > first;
    const labels = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
    const cells = shown.map(w => [0, 1, 2, 3, 4, 5, 6].map(i => {
      const d = addDays(w, i);
      if (d < plan.startDate || d > last) return '<div class="cal-cell cal-out"></div>';
      const st = dayStatus(d, plan, prog, model);
      const info = planInfo(plan, d);
      const num = Number(d.slice(8));
      const title = `${fmtDate(d)}: ${{ done: 'done', missed: 'missed', partial: 'partly done', today: 'today', future: info.practiceTest ? 'practice test' : PHASES[info.phase].name.toLowerCase(), rest: 'rest', testday: 'SAT day' }[st]}`;
      const mark = st === 'done' ? ICON_CHECK : st === 'testday' ? '★' : num;
      return `<div class="cal-cell cal-${st}${info.practiceTest ? ' cal-pt' : ''}${d === t ? ' cal-is-today' : ''}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">${mark}</div>`;
    }).join('')).join('');
    return `
      <div class="cal">
        <div class="cal-grid cal-head">${labels.map(l => `<div>${l}</div>`).join('')}</div>
        <div class="cal-grid">${cells}</div>
        <div class="cal-legend">
          <span><i class="lg lg-done"></i>Done</span><span><i class="lg lg-partial"></i>Partly</span><span><i class="lg lg-missed"></i>Missed</span><span><i class="lg lg-pt"></i>Practice test</span>
        </div>
        ${limited || hiddenBefore ? `<button type="button" class="btn-link cal-more" data-plan="cal-all">Show full calendar</button>` : showAll && weeks.length > 6 ? `<button type="button" class="btn-link cal-more" data-plan="cal-less">Show less</button>` : ''}
      </div>`;
  }

  const CHECKLIST = [
    ['bluebook', 'Bluebook app installed, updated, and exam setup done'],
    ['charged', 'Device fully charged, charger packed'],
    ['ticket', 'Admission ticket (printed or on your phone)'],
    ['id', 'Acceptable photo ID'],
    ['pencils', 'Pencils or pens for scratch paper'],
    ['calc', 'Approved calculator, if you use one (Desmos is built in)'],
    ['snacks', 'Snacks and water for the break'],
    ['route', 'Route planned; arrive by 7:45 AM'],
    ['sleep', 'Phone away and lights out early tonight'],
  ];

  function renderPlanScreen() {
    const el = document.getElementById('screen-plan');
    if (!el) return;
    const plan = getPlan();
    if (!hasPlan(plan)) {
      el.innerHTML = `<div class="plan-wrap"><div class="plan-panel plan-empty">
        <div class="ob-hero-icon">${ICON_CAL}</div>
        <h2>No plan yet</h2><p class="muted">Tell us your SAT date and we'll build a daily plan that ends on test day.</p>
        <button class="btn primary big" data-plan="onboard">Set up my plan</button></div></div>`;
      return;
    }
    const info = planInfo(plan);
    const prog = getProgress();
    const model = learnerModel();
    const sum = summary(plan, prog, model);
    const { done } = dayRecord(info.date, plan, prog, model);
    const editOpen = !!_planOpts.edit || info.phase === 'past';
    const showAll = !!_planOpts.calAll;

    let hero;
    if (info.phase === 'past') {
      hero = `<div class="plan-hero"><div class="ph-emoji">🎉</div><div class="ph-label">Your SAT was on ${escapeHtml(fmtLong(plan.testDate))}</div>
        <p class="ph-sub">Hope it went well. Retaking? Set your next date below and we'll build a fresh plan.</p></div>`;
    } else if (info.phase === 'testday') {
      hero = `<div class="plan-hero plan-hero-luck"><div class="ph-emoji">🍀</div><div class="ph-big ph-luck">Good luck today!</div>
        <p class="ph-sub">${sum.qDone ? `You put in ${plural(sum.qDone, 'question')}${sum.tests ? ` and ${plural(sum.tests, 'practice test')}` : ''}. ` : ''}Read each question carefully, skip and come back when stuck, and never leave an answer blank.</p></div>`;
    } else {
      hero = `<div class="plan-hero">
        <div class="ph-big">${info.left}</div>
        <div class="ph-label">${info.left === 1 ? 'day' : 'days'} to your SAT</div>
        <div class="ph-date">${escapeHtml(fmtLong(plan.testDate))}${plan.booked ? '' : ' · target date, not booked yet'}</div>
        <div class="ph-meta"><span class="pc-phase phase-${info.phase}">${PHASES[info.phase].name}</span><span>Day ${info.dayIdx} of ${info.total}</span></div>
      </div>`;
    }

    let today_ = '';
    if (info.phase === 'rest') {
      today_ = `<div class="plan-panel">
        <h3>Tomorrow's the day</h3>
        <p class="muted">No new practice today: rest is part of the plan. Get everything ready tonight.</p>
        <ul class="plan-checklist">${CHECKLIST.map(([k, label]) => `<li><label><input type="checkbox" data-check="${k}" ${prog.checklist[k] ? 'checked' : ''}><span>${escapeHtml(label)}</span></label></li>`).join('')}</ul>
        ${typeof renderCheatsheets === 'function' ? '<button class="btn" data-plan="cheatsheet">Test Day playbook</button>' : ''}
      </div>`;
    } else if (info.phase === 'testday') {
      today_ = `<div class="plan-panel"><h3>Quick reminders</h3><ul class="plan-tips">
        <li>Arrive early with your device, charger, ID and admission ticket.</li>
        <li>Use the Desmos calculator in Bluebook for any graphing or system question.</li>
        <li>Module 2 adapts to Module 1: accuracy early pays off.</li>
        <li>Use the break to eat, drink and reset. One tough question doesn't decide your score.</li></ul>
        ${typeof renderCheatsheets === 'function' ? '<button class="btn" data-plan="cheatsheet">Test Day playbook</button>' : ''}</div>`;
    } else if (info.study) {
      const set = getDailySet();
      const mix = set ? set.mix : null;
      const rec = prog.days[info.date] || {};
      today_ = `<div class="plan-panel plan-today${done ? ' is-done' : ''}">
        <div class="pt-head"><h3>${info.practiceTest ? 'Today: practice test' : info.phase === 'taper' ? "Today's review" : "Today's set"}</h3>${done ? `<span class="pt-done">${ICON_CHECK} Done</span>` : ''}</div>
        ${info.practiceTest ? `<p class="muted">It's Saturday: take a full timed practice test to track your progress and build stamina. Short on time? Do today's set instead.</p>` : `<p class="muted">${escapeHtml(PHASES[info.phase].desc)}</p>`}
        <div class="pt-stats"><div><strong>${info.size.total}</strong><small>questions</small></div><div><strong>~${info.minutes}</strong><small>minutes</small></div>
          ${mix ? (mix.weak ? `<div><strong>${mix.weak}</strong><small>weak-skill</small></div>` : `<div><strong>${new Set(set.questions.map(q => q.topic)).size}</strong><small>skills</small></div>`) + `<div><strong>${mix.review}</strong><small>review</small></div>` : ''}</div>
        ${done && rec.answered ? `<p class="pt-result">${rec.correct || 0} of ${rec.answered} correct today. Nice work.</p>` : ''}
        <div class="pt-actions">
          ${info.practiceTest ? `<button class="btn primary" data-plan="test">Start practice test</button><button class="btn" data-plan="start">${done ? 'Redo' : 'Do'} today's set</button>`
            : `<button class="btn primary" data-plan="start">${done ? 'Practice this set again' : "Start today's set"}</button>`}
        </div>
      </div>`;
    }

    const focus = weekFocus(model);
    const focusHtml = info.study ? `<div class="plan-panel">
        <h3>This week's focus</h3>
        ${focus.length ? `<div class="plan-chips">${focus.map(t => {
          const ts = model.topics.get(t);
          return `<span class="plan-chip"><span class="chip-sec">${t && bankIndex().topics.get(t)?.section === 'math' ? 'Math' : 'R&amp;W'}</span>${escapeHtml(niceSkill(t))}${ts && ts.attempts ? `<small>${Math.round(ts.missRate * 100)}% missed</small>` : ''}</span>`;
        }).join('')}</div>` : `<p class="muted">Still diagnosing. Finish a few daily sets and your weakest skills show up here.</p>`}
      </div>` : '';

    const pctDays = sum.daysPlanned ? Math.round(sum.daysDone / sum.daysPlanned * 100) : 0;
    const progressHtml = `<div class="plan-panel">
        <h3>Planned vs done</h3>
        <div class="plan-sum">
          <div><strong>${sum.daysDone}<span>/${sum.daysPlanned}</span></strong><small>days completed</small></div>
          <div><strong>${sum.qDone}<span>/${sum.qPlanned}</span></strong><small>questions</small></div>
          <div><strong>${sum.accuracy == null ? '—' : sum.accuracy + '%'}</strong><small>accuracy</small></div>
          <div><strong>${sum.tests}</strong><small>practice tests</small></div>
        </div>
        ${sum.daysPlanned ? `<div class="pc-meter"><i style="width:${pctDays}%"></i></div>` : ''}
        ${calendarHtml(plan, prog, model, showAll)}
      </div>`;

    const phaseHtml = info.phase !== 'past' ? `<div class="plan-panel"><h3>Your plan</h3>${timelineHtml(plan, info, true)}</div>` : '';

    const minD = addDays(today(), 1);
    const editHtml = `<details class="plan-panel plan-edit" ${editOpen ? 'open' : ''}>
        <summary><h3>${info.phase === 'past' ? 'Set your next test date' : 'Change test date, goal or time'}</h3></summary>
        <label class="field"><span>Test date</span><input type="date" id="plan-date" min="${minD}" max="${addDays(today(), MAX_DAYS_OUT)}" value="${plan.testDate > today() ? plan.testDate : ''}"></label>
        <label class="plan-booked"><input type="checkbox" id="plan-booked" ${plan.booked && info.phase !== 'past' ? 'checked' : ''}> <span>I've booked this date</span></label>
        <div class="ob-label">Target score</div>
        <div class="ob-options ob-targets compact">${TARGETS.map(o => `<button type="button" class="ob-opt${plan.target === o.v ? ' on' : ''}" data-edit-target="${o.v}"><strong>${o.label}</strong></button>`).join('')}</div>
        <div class="ob-label">Time per day</div>
        <div class="ob-options ob-minutes compact">${MINUTE_OPTIONS.map(m => `<button type="button" class="ob-opt${plan.minutes === m ? ' on' : ''}" data-edit-minutes="${m}"><strong>${m} min</strong></button>`).join('')}</div>
        <p class="plan-saved muted small" id="plan-saved" aria-live="polite"></p>
      </details>`;

    const order = info.phase === 'past' ? [hero, editHtml, progressHtml] : [hero, today_, focusHtml, phaseHtml, progressHtml, editHtml];
    el.innerHTML = `<div class="plan-wrap">${order.join('')}</div>`;
    _planOpts = { ..._planOpts, edit: false };
  }

  function planScreenClick(e) {
    const b = e.target.closest('[data-edit-target],[data-edit-minutes]');
    if (!b) return;
    const plan = getPlan(); if (!hasPlan(plan)) return;
    if (b.dataset.editTarget) plan.target = Number(b.dataset.editTarget);
    if (b.dataset.editMinutes) plan.minutes = Number(b.dataset.editMinutes);
    savePlan(plan);
    _planOpts.edit = true;
    renderPlanScreen();
    flashSaved();
  }
  function planScreenChange(e) {
    const plan = getPlan(); if (!hasPlan(plan)) return;
    if (e.target.dataset.check) {
      const prog = getProgress(); prog.checklist[e.target.dataset.check] = e.target.checked; saveProgress(prog);
      return;
    }
    if (e.target.id === 'plan-date') {
      const v = e.target.value;
      if (!isYmd(v) || v <= today()) { flashSaved('Pick a date after today.'); return; }
      if (v > addDays(today(), MAX_DAYS_OUT)) { flashSaved('Pick a date in the next 18 months.'); return; }
      const wasPast = plan.testDate < today();
      plan.testDate = v;
      plan.booked = !!document.getElementById('plan-booked')?.checked;
      if (wasPast) { plan.startDate = today(); const prog = getProgress(); prog.focus = null; prog.checklist = {}; saveProgress(prog); }
      savePlan(plan);
    } else if (e.target.id === 'plan-booked') {
      plan.booked = e.target.checked; savePlan(plan);
    } else return;
    _planOpts.edit = true;
    renderPlanScreen();
    flashSaved();
  }
  function flashSaved(msg = 'Saved. Your plan is updated.') {
    const s = document.getElementById('plan-saved');
    if (s) s.textContent = msg;
  }

  // ---------- shared click handling (home card + plan screen) ----------
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-plan]');
    if (!b || !b.closest('#home-plan-card, #screen-plan')) return;
    const act = b.dataset.plan;
    if (act === 'open-card') { if (e.target.closest('button')) return; openPlan(); return; }
    if (act === 'start') startDailySet();
    else if (act === 'test') go('screen-test-setup');
    else if (act === 'open') openPlan();
    else if (act === 'edit') openPlan({ edit: true });
    else if (act === 'onboard') showOnboarding();
    else if (act === 'cheatsheet') openTestDayCheatsheet();
    else if (act === 'cal-all' || act === 'cal-less') { _planOpts.calAll = act === 'cal-all'; renderPlanScreen(); }
  });
  document.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('#home-plan-card [data-plan="open-card"]')) { e.preventDefault(); openPlan(); }
  });

  // ---------- wiring ----------
  registerScreen('onboarding', 'Welcome');
  registerScreen('plan', 'Your SAT Plan');
  const obEl = document.getElementById('screen-onboarding');
  if (obEl) { obEl.addEventListener('click', onboardingClick); obEl.addEventListener('input', onboardingInput); obEl.addEventListener('change', onboardingInput); }
  const psEl = document.getElementById('screen-plan');
  if (psEl) { psEl.addEventListener('click', planScreenClick); psEl.addEventListener('change', planScreenChange); }

  let _onboardChecked = false;
  function maybeOnboard() {
    if (_onboardChecked) return false;
    if (getPlan()) { _onboardChecked = true; return false; }
    if (currentSession || fullSatState) return false;   // never on top of a quiz
    const home = document.getElementById('screen-home');
    if (!home || home.hidden) return false;
    _onboardChecked = true;
    showOnboarding();
    return true;
  }
  on('home:refresh', () => { if (!maybeOnboard()) renderHomeCard(); });
  on('questions:loaded', () => { _index = null; renderHomeCard(); if (!document.getElementById('screen-plan')?.hidden) renderPlanScreen(); });
  on('screen:shown', id => {
    document.body.classList.toggle('plan-onboarding', id === 'screen-onboarding' || !document.getElementById('screen-onboarding')?.hidden);
    if (id === 'screen-plan') renderPlanScreen();
  });

  // Public API (also the hook a future per-test-date paywall can key on).
  window.Plan = {
    get: getPlan, info: () => (hasPlan() ? planInfo(getPlan()) : null), today,
    dailySet: getDailySet, startDailySet, open: openPlan, onboard: showOnboarding,
  };
})();
