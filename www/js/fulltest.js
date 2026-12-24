// v2 feature module: fulltest (see docs/V2_ARCHITECTURE.md)
// Full adaptive practice test: module assembly + routing, score estimate,
// mistake review (#screen-test-review), saved tests, resume after reload.
// Globals kept for app.js callers: startFullSat, startFullSatModule,
// showModuleBreak, showFullSatResults (fullSatState is declared in app.js).
'use strict';

KEY.fullTests = 'sat-app:full-tests';                 // last 10 completed full tests
KEY.fullTestProgress = 'sat-app:full-test-progress';  // the test in progress (for resume)

const FT = {
  modules: { rw: { count: 27, minutes: 32 }, math: { count: 22, minutes: 35 } },
  plan: [
    { key: 'rw1', section: 'rw', no: 1 }, { key: 'rw2', section: 'rw', no: 2 },
    { key: 'math1', section: 'math', no: 1 }, { key: 'math2', section: 'math', no: 2 },
  ],
  // Difficulty weights for routing and scoring (easy, medium, hard).
  weights: { 1: 1, 2: 1.5, 3: 2 },
  routeThreshold: 0.6,
  mix: {
    m1: { 1: 1, 2: 1, 3: 1 },
    harder: { 1: 0.10, 2: 0.37, 3: 0.53 },
    easier: { 1: 0.53, 2: 0.37, 3: 0.10 },
  },
  // Approximate domain share per module on the Digital SAT.
  domainShare: {
    rw: { 'craft-structure': 0.28, 'information-ideas': 0.26, 'conventions': 0.26, 'expression-ideas': 0.20 },
    math: { 'algebra': 0.35, 'advanced-math': 0.35, 'psda': 0.15, 'geometry-trig': 0.15 },
  },
  // R&W questions appear grouped by domain in this order, easier to harder within a skill.
  rwOrder: ['craft-structure', 'information-ideas', 'conventions', 'expression-ideas'],
  frShare: 0.27,   // share of math questions that are student-produced responses
  keep: 10,
};
const FT_DIFF = { 1: 'Easy', 2: 'Medium', 3: 'Hard' };
const FT_ROUTE = { harder: 'Harder', easier: 'Easier' };

// ---------- small helpers ----------
function ftLabel(mod) { return `${sectionName(mod.section)} · Module ${mod.no}`; }
function ftDiff(q) { return Number(q.difficulty) || 2; }
function ftClamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function ftR10(v) { return Math.round(v / 10) * 10; }
function ftSec(ms) {
  const t = Math.round((ms || 0) / 1000);
  return t < 60 ? `${t}s` : `${Math.floor(t / 60)}m ${String(t % 60).padStart(2, '0')}s`;
}
function ftClock(ms) {
  const t = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}
// Largest-remainder split of `total` across weighted keys.
function ftApportion(total, shares) {
  const keys = Object.keys(shares);
  const sum = keys.reduce((a, k) => a + shares[k], 0) || 1;
  const raw = keys.map(k => total * shares[k] / sum);
  const out = {};
  keys.forEach((k, i) => { out[k] = Math.floor(raw[i]); });
  const left = total - keys.reduce((a, k) => a + out[k], 0);
  keys.map((k, i) => [k, raw[i] - out[k]]).sort((a, b) => b[1] - a[1]).slice(0, left).forEach(([k]) => { out[k] += 1; });
  return out;
}
function ftExpand(counts) {
  const a = [];
  Object.entries(counts).forEach(([k, n]) => { for (let i = 0; i < n; i++) a.push(k); });
  return a;
}
// Questions are shuffled with shuffleChoices(); store the order compactly as the
// displayed letter of each original letter ("CADB": A->C, B->A, ...).
function ftLetters(q) { return ['A', 'B', 'C', 'D'].filter(l => q.choices && q.choices[l] != null); }
function ftMapStr(q) {
  if (isFreeResponse(q) || !q.letterMap) return '';
  return ftLetters(q).map(l => q.letterMap[l] || l).join('');
}
function ftApplyMap(q, mapStr) {
  if (isFreeResponse(q) || !mapStr) return { ...q };
  const letters = ftLetters(q);
  if (mapStr.length !== letters.length) return { ...q };
  if ([...mapStr].some(l => !letters.includes(l)) || new Set(mapStr).size !== letters.length) return { ...q };
  const letterMap = {}, choices = {};
  letters.forEach((orig, i) => { letterMap[orig] = mapStr[i]; });
  letters.forEach(shown => { choices[shown] = q.choices[letters.find(o => letterMap[o] === shown)]; });
  return { ...q, choices, answer: letterMap[q.answer] || q.answer, letterMap };
}
function ftToOrig(q, ans) {
  if (ans == null || ans === '') return null;
  if (isFreeResponse(q) || !q.letterMap) return String(ans);
  return Object.keys(q.letterMap).find(k => q.letterMap[k] === ans) || String(ans);
}
function ftToShown(q, given) {
  if (given == null || given === '') return null;
  if (isFreeResponse(q) || !q.letterMap) return given;
  return q.letterMap[given] || given;
}

// ---------- module assembly ----------
// Picks `count` questions for one module. Each slot wants a (difficulty, domain, type);
// the closest unused question wins, preferring unseen, then seen, then mastered ones,
// so a thin pool degrades to adjacent difficulty / other domains instead of failing.
function ftBuildModule(section, mix, usedIds) {
  const count = FT.modules[section].count;
  const pool = allQuestions.filter(q => q.section === section && q.answer != null && !usedIds.has(q.id));
  if (!pool.length) return [];
  const seen = getSeenIds(), mastered = getMasteredIds();
  const fresh = q => mastered.has(q.id) ? 6 : seen.has(q.id) ? 3 : 0;

  const n = Math.min(count, pool.length);
  const diffSlots = shuffle(ftExpand(ftApportion(n, mix)).map(Number));
  const shares = {};
  Object.entries(FT.domainShare[section]).forEach(([d, w]) => { if (pool.some(q => q.domain === d)) shares[d] = w; });
  const domSlots = Object.keys(shares).length ? shuffle(ftExpand(ftApportion(n, shares))) : new Array(n).fill(null);
  let typeSlots = new Array(n).fill(null);
  if (section === 'math' && pool.some(isFreeResponse) && pool.some(q => !isFreeResponse(q))) {
    const fr = Math.round(n * FT.frShare);
    typeSlots = shuffle([...new Array(fr).fill('fr'), ...new Array(n - fr).fill('mc')]);
  }
  const slots = diffSlots.map((d, i) => ({ d, dom: domSlots[i], type: typeSlots[i] }));
  const exact = s => pool.filter(q => ftDiff(q) === s.d && (!s.dom || q.domain === s.dom) &&
    (!s.type || (isFreeResponse(q) ? 'fr' : 'mc') === s.type)).length;
  slots.forEach(s => { s.supply = exact(s); });
  slots.sort((a, b) => a.supply - b.supply);   // fill the scarcest slots first

  const taken = new Set(), chosen = [];
  slots.forEach(s => {
    let best = Infinity, cands = [];
    for (const q of pool) {
      if (taken.has(q.id)) continue;
      let p = 10 * Math.abs(ftDiff(q) - s.d) + fresh(q);
      if (s.dom && q.domain !== s.dom) p += 4;
      if (s.type && (isFreeResponse(q) ? 'fr' : 'mc') !== s.type) p += 2;
      if (p < best) { best = p; cands = [q]; } else if (p === best) cands.push(q);
    }
    if (!cands.length) return;
    const q = cands[Math.floor(Math.random() * cands.length)];
    taken.add(q.id);
    chosen.push(q);
  });
  return ftOrder(section, chosen);
}
function ftOrder(section, qs) {
  const skillKeys = Object.keys(skillTaxonomy.skills || {});
  const domIdx = q => { const i = FT.rwOrder.indexOf(q.domain); return i < 0 ? 0 : i; };
  const skIdx = q => { const i = skillKeys.indexOf(q.topic); return i < 0 ? 999 : i; };
  const base = shuffle(qs);
  if (section === 'math') return base.sort((a, b) => ftDiff(a) - ftDiff(b));
  return base.sort((a, b) => domIdx(a) - domIdx(b) || skIdx(a) - skIdx(b) ||
    String(a.topic).localeCompare(String(b.topic)) || ftDiff(a) - ftDiff(b));
}

// ---------- test flow ----------
async function startFullSat() {
  if (!allQuestions.length) { notify('Questions are still loading. Try again in a moment.'); return; }
  if (window.Paywall && !Paywall.check('fullTest', { proceed: startFullSat })) return;   // js/paywall.js (resuming is never gated)
  if (load(KEY.fullTestProgress, null) &&
      !await askConfirm({ title: 'Start a new practice test?', body: 'You have a practice test in progress. Starting a new one discards it.', ok: 'Discard and start new', cancel: 'Keep it' })) return;
  ftClearProgress();
  const now = Date.now();
  fullSatState = {
    id: now, startedAt: now, plan: FT.plan.map(p => ({ ...p })), current: 0,
    routes: {}, results: [], usedIds: new Set(), phase: 'module',
  };
  startFullSatModule(0);
}

function startFullSatModule(idx) {
  const st = fullSatState;
  const mod = st.plan[idx];
  const mix = mod.no === 1 ? FT.mix.m1 : FT.mix[st.routes[mod.section] || 'easier'];
  const qs = ftBuildModule(mod.section, mix, st.usedIds).map(shuffleChoices);
  if (!qs.length) {
    notify(`There aren't enough ${sectionName(mod.section)} questions left for this module.`);
    showFullSatResults();
    return;
  }
  qs.forEach(q => st.usedIds.add(q.id));
  addSeenIds(qs.map(q => q.id));
  const cfg = FT.modules[mod.section];
  const durationMs = Math.round(cfg.minutes * 60000 * qs.length / cfg.count);
  st.current = idx;
  st.phase = 'module';
  const now = Date.now();
  currentSession = {
    mode: 'test', kind: 'full', moduleLabel: ftLabel(mod), moduleIdx: idx,
    questions: qs, answers: new Array(qs.length).fill(null),
    times: new Array(qs.length).fill(0),
    flagged: new Set(), idx: 0, startedAt: now, durationMs,
    deadline: now + durationMs, _qStart: now,
  };
  ftGo('screen-quiz');
  renderQuiz();
  startTimer();
  ftSaveProgress();
}

// Turns the finished module in currentSession into a stored module record.
function ftCloseModule() {
  const st = fullSatState, s = currentSession;
  if (!st || st.phase !== 'module' || !s || s.kind !== 'full' || s.moduleIdx !== st.current) return null;
  stopTimer();
  recordElapsed();
  const mod = st.plan[s.moduleIdx];
  const now = Date.now();
  let earned = 0, possible = 0, score = 0;
  const items = s.questions.map((q, i) => {
    const ok = isCorrectAnswer(q, s.answers[i]);
    const w = FT.weights[ftDiff(q)] || 1;
    possible += w;
    if (ok) { earned += w; score += 1; }
    return { id: q.id, given: ftToOrig(q, s.answers[i]), map: ftMapStr(q), ms: Math.round(s.times[i] || 0), flag: s.flagged.has(i) ? 1 : 0 };
  });
  const rec = {
    key: mod.key, section: mod.section, no: mod.no, label: ftLabel(mod),
    route: mod.no === 2 ? (st.routes[mod.section] || 'easier') : null,
    score, total: items.length, expected: FT.modules[mod.section].count,
    earned, possible, durationMs: now - s.startedAt,
    timeUp: !!(s.deadline && now >= s.deadline - 1000), items,
  };
  st.results.push(rec);
  if (mod.no === 1) st.routes[mod.section] = possible && earned / possible >= FT.routeThreshold ? 'harder' : 'easier';
  addSeenIds(s.questions.map(q => q.id));
  addMasteredIds(s.questions.filter((q, i) => isCorrectAnswer(q, s.answers[i])).map(q => q.id));
  st.current = s.moduleIdx + 1;
  st.phase = 'break';
  st.breakStartedAt = now;
  return rec;
}

function showModuleBreak() {
  if (!fullSatState) return;
  if (fullSatState.phase === 'module' && !ftCloseModule()) { stopTimer(); return; }
  if (fullSatState.phase !== 'break') { stopTimer(); return; }
  if (fullSatState.current >= fullSatState.plan.length) { showFullSatResults(); return; }
  ftSaveProgress();
  ftGo('screen-module-break');
  ftRenderBreak();
}

let ftBreakTimer = null;
function ftRenderBreak() {
  const st = fullSatState;
  const last = st.results[st.results.length - 1];
  const next = st.plan[st.current];
  const scr = document.getElementById('screen-module-break');
  const answered = last ? last.items.filter(it => it.given != null).length : 0;
  document.getElementById('break-module-name').textContent = last ? `${last.label} complete` : 'Module complete';
  document.getElementById('break-score').textContent = last ? `${answered} / ${last.total}` : '—';
  const lbl = scr.querySelector('.break-score-label');
  if (lbl) lbl.textContent = 'answered';
  const cfg = FT.modules[next.section];
  const sectionBreak = last && last.section !== next.section;
  const nextLbl = document.getElementById('break-next-label');
  nextLbl.innerHTML = sectionBreak
    ? `Section break. On test day you get 10 minutes here. <span id="ft-break-clock" class="ft-break-clock"></span>
       <br>Next: <strong>${escapeHtml(ftLabel(next))}</strong> · ${cfg.count} questions · ${cfg.minutes} min`
    : `Next: <strong>${escapeHtml(ftLabel(next))}</strong> · ${cfg.count} questions · ${cfg.minutes} min` +
      (next.no === 2 ? '<br><span class="small">Module 2 adapts to how you did on Module 1. You\'ll see which version you got after the test.</span>' : '');
  const btn = document.getElementById('break-continue');
  btn.textContent = sectionBreak ? 'Start the Math section' : 'Start next module';
  btn.onclick = () => startFullSatModule(fullSatState.current);
  const quit = document.getElementById('break-quit');
  quit.textContent = 'End test & see results';
  quit.onclick = async () => {
    const ok = await askConfirm({
      title: 'End the test now?',
      body: 'Modules you haven\'t taken won\'t be scored, so you may not get a total score range.',
      ok: 'End test and see results', cancel: 'Keep going',
    });
    if (ok && fullSatState) showFullSatResults();
  };
  clearInterval(ftBreakTimer);
  if (sectionBreak) {
    const tick = () => {
      const el = document.getElementById('ft-break-clock');
      if (!el || scr.hidden || !fullSatState) { clearInterval(ftBreakTimer); return; }
      const left = 10 * 60000 - (Date.now() - (fullSatState.breakStartedAt || Date.now()));
      el.textContent = left > 0 ? `Break time left: ${ftClock(left)}` : 'Break over. Start when you\'re ready.';
    };
    tick();
    ftBreakTimer = setInterval(tick, 1000);
  }
}

// ---------- scoring ----------
// Section estimate from difficulty-weighted performance and the Module 2 route.
function ftSectionEstimate(m1, m2) {
  if (!m1 || !m2) return null;
  const p1 = m1.possible ? m1.earned / m1.possible : 0;
  const p2 = m2.possible ? m2.earned / m2.possible : 0;
  const harder = m2.route === 'harder';
  const band = harder ? 0.45 + 0.55 * p2 : 0.80 * p2;  // easier route tops out near 630
  const theta = 0.4 * p1 + 0.6 * band;
  const mid = ftClamp(ftR10(200 + 600 * theta), 200, 800);
  const margin = 30 + ((m1.total < m1.expected || m2.total < m2.expected) ? 20 : 0);
  return { mid, low: ftClamp(mid - margin, 200, 800), high: ftClamp(mid + margin, 200, 800),
    route: m2.route, p1: Math.round(p1 * 100), p2: Math.round(p2 * 100) };
}
function ftEstimate(results) {
  const by = k => results.find(r => r.key === k);
  const sections = { rw: ftSectionEstimate(by('rw1'), by('rw2')), math: ftSectionEstimate(by('math1'), by('math2')) };
  let total = null;
  if (sections.rw && sections.math) {
    const mid = sections.rw.mid + sections.math.mid;
    total = { mid, low: ftClamp(mid - 40, 400, 1600), high: ftClamp(mid + 40, 400, 1600) };
  }
  return { sections, total };
}

// ---------- finishing ----------
function showFullSatResults() {
  const st = fullSatState;
  if (!st) return;
  if (st.phase === 'module') ftCloseModule();
  stopTimer();
  clearInterval(ftBreakTimer);
  st.phase = 'done';
  const results = st.results;
  const sessionTs = Date.now();
  const totalCorrect = results.reduce((a, r) => a + r.score, 0);
  const totalQ = results.reduce((a, r) => a + r.total, 0);
  const totalMs = results.reduce((a, r) => a + r.durationMs, 0);
  const estimate = ftEstimate(results);
  const test = {
    id: sessionTs, when: sessionTs, startedAt: st.startedAt, durationMs: totalMs,
    score: totalCorrect, total: totalQ, routes: { ...st.routes }, estimate,
    partial: results.length < st.plan.length, modules: results,
  };
  const saved = load(KEY.fullTests, []);
  saved.unshift(test);
  if (!save(KEY.fullTests, saved.slice(0, FT.keep))) save(KEY.fullTests, saved.slice(0, 3));
  ftClearProgress();

  // Rebuild the displayed (shuffled) questions for the log, CSV export and insights.
  const data = ftSessionData(test);
  if (totalQ) bumpStats(totalQ, totalCorrect);
  const hist = getHistory();
  hist.unshift({ when: sessionTs, mode: 'test', kind: 'full', score: totalCorrect, total: totalQ, durationMs: totalMs,
    estimate: estimate.total ? { low: estimate.total.low, high: estimate.total.high } : null,
    routes: { ...st.routes }, partial: test.partial || undefined });
  save(KEY.history, hist.slice(0, 50));
  const session = { mode: 'test', kind: 'full', source: 'fulltest', questions: data.questions, answers: data.answers,
    times: data.times, flagged: new Set(data.flagged), durationMs: totalMs, startedAt: st.startedAt, fullTestId: test.id };
  if (data.questions.length) {
    const rows = appendQuestionLog(sessionTs, new Date(sessionTs).toISOString(), 'Test_full',
      data.questions, data.answers, data.times, totalMs);
    emit('session:finished', { session, record: hist[0], rows });
  }
  currentSession = session;
  fullSatState = null;
  ftRenderResults(test);
  ftGo('screen-results');
  emit('results:shown', { session });
}

function ftSessionData(test) {
  const out = { questions: [], answers: [], times: [], flagged: [] };
  test.modules.forEach(m => m.items.forEach(it => {
    const base = questionById.get(it.id);
    if (!base) return;
    const q = ftApplyMap(base, it.map);
    if (it.flag) out.flagged.push(out.questions.length);
    out.questions.push(q);
    out.answers.push(ftToShown(q, it.given));
    out.times.push(it.ms || 0);
  }));
  return out;
}

function ftCounts(test) {
  const c = { all: 0, incorrect: 0, skipped: 0, marked: 0, missed: [] };
  test.modules.forEach(m => m.items.forEach(it => {
    const q = questionById.get(it.id);
    if (!q) return;
    c.all += 1;
    if (it.flag) c.marked += 1;
    if (it.given == null) { c.skipped += 1; c.missed.push(q); }
    else if (!isCorrectAnswer(q, it.given)) { c.incorrect += 1; c.missed.push(q); }
  }));
  return c;
}

// Score range on the 400-1600 scale as a bullet: one band for this test, a tick for the last one.
function ftEstimateHtml(est, opts = {}) {
  const pos = v => ((ftClamp(v, 400, 1600) - 400) / 1200 * 100).toFixed(2);
  const sec = (key) => {
    const e = est.sections[key];
    if (!e) return `<div class="ft-est-sec"><span>${sectionName(key)}</span><strong>—</strong><small>Take both modules to get a range</small></div>`;
    return `<div class="ft-est-sec"><span>${sectionName(key)}</span><strong>${e.low}–${e.high}</strong>
      <small>${e.p1}% of Module 1's weighted points, so you got the <b>${FT_ROUTE[e.route].toLowerCase()}</b> Module 2</small></div>`;
  };
  const t = est.total, prev = opts.prev && opts.prev.total ? opts.prev.total : null;
  const prevMid = prev ? Math.round((prev.low + prev.high) / 2) : null;
  const bullet = t ? `
    <div class="est-bullet" role="img" aria-label="Range ${t.low} to ${t.high} on the 400 to 1600 scale${prev ? `. Last test: ${prev.low} to ${prev.high}` : ''}">
      <div class="est-track"></div>
      ${prev ? `<div class="est-prev" style="left:${pos(prevMid)}%"></div>` : ''}
      <div class="est-band" style="left:${pos(t.low)}%;width:${Math.max(1.5, (t.high - t.low) / 12).toFixed(2)}%"></div>
    </div>
    <div class="est-scale" aria-hidden="true"><span>400</span>${prev ? `<span class="est-scale-prev" style="left:${ftClamp(Number(pos(prevMid)), 18, 82)}%">Last test ${prev.low}–${prev.high}</span>` : ''}<span>1600</span></div>` : '';
  return `<div class="ft-estimate${opts.compact ? ' compact' : ''}">
    <section class="est" aria-labelledby="ft-est-label">
      <div class="est-label" id="ft-est-label">Estimated score range</div>
      <div class="est-big">${t ? `${t.low}–${t.high}` : 'No total yet'}</div>
      <p class="est-note">${t ? 'An estimate from this practice test, not an official SAT score.' : 'Finish all four modules to get a total range.'}</p>
      ${bullet}
    </section>
    ${opts.compact ? '' : `<details class="ft-est-how"><summary><svg class="i s" aria-hidden="true"><use href="#i-info"/></svg>How we estimate this range</summary>
      <p>Each section has two modules. Module 1 mixes easy, medium and hard questions. If you earned at least
      ${Math.round(FT.routeThreshold * 100)}% of Module 1's difficulty-weighted points (easy 1, medium 1.5, hard 2),
      you got the harder Module 2; otherwise you got the easier one, as on the real adaptive test.</p>
      <p>Your section estimate blends Module 1 (40%) with Module 2 (60%). Correct answers on the harder Module 2
      count for more, and the easier route tops out in the low-to-mid 600s, roughly like the real test.
      Unanswered questions count as wrong. We show about ±30 points per section and ±40 for the total,
      because a single practice test can't pin a score down exactly.</p>
      <p>The College Board scores the real SAT with item statistics we don't have, so treat this as a guide to
      where you are, not a prediction of your test-day score.</p></details>`}
    <div class="ft-est-sections">${sec('rw')}${sec('math')}</div>
  </div>`;
}

function ftRenderResults(test) {
  const pct = test.total ? Math.round(test.score / test.total * 100) : 0;
  document.getElementById('result-score').textContent = `${test.score} / ${test.total}`;
  document.getElementById('result-pct').textContent = `${pct}% correct`;
  const summary = document.getElementById('results-summary');
  if (summary) { summary.classList.remove('good', 'okay', 'low'); summary.classList.add(pct >= 80 ? 'good' : pct >= 60 ? 'okay' : 'low'); }
  const bar = document.getElementById('result-bar');
  if (bar) { bar.style.width = '0%'; setTimeout(() => { bar.style.width = pct + '%'; }, 100); }
  const timeEl = document.getElementById('result-time');
  timeEl.hidden = false;
  timeEl.textContent = `Total time: ${fmtDuration(test.durationMs)}${test.partial ? ' · test ended early' : ''}`;

  const prev = load(KEY.fullTests, []).find(t => t.id < test.id && t.estimate && t.estimate.total);
  document.getElementById('results-estimate').innerHTML = ftEstimateHtml(test.estimate, { prev: prev ? prev.estimate : null });
  document.getElementById('result-breakdown').innerHTML = test.modules.map(m =>
    `<div class="breakdown-item ft-mod-item"><strong>${m.score}/${m.total}</strong>${escapeHtml(m.label)}
      <span class="ft-route ${m.route || 'mixed'}">${m.route ? FT_ROUTE[m.route] + ' module' : 'Mixed difficulty'}</span>
      ${m.timeUp ? '<span class="ft-route timeup">Time ran out</span>' : ''}</div>`).join('');

  const c = ftCounts(test);
  const tools = document.getElementById('results-review-tools');
  tools.innerHTML = `<div class="ft-tools">
    <div class="ft-counts">
      <span><b>${c.incorrect}</b> incorrect</span><span><b>${c.skipped}</b> skipped</span><span><b>${c.marked}</b> marked for review</span>
    </div>
    <div class="ft-tools-btns">
      <button class="btn primary" id="ft-open-review">${c.missed.length ? `Review ${c.missed.length} mistake${c.missed.length === 1 ? '' : 's'}` : 'Review the test'}</button>
      <button class="btn" id="ft-retry" ${c.missed.length ? '' : 'disabled'}>Retry my mistakes (${c.missed.length})</button>
    </div></div>`;
  document.getElementById('ft-open-review').onclick = () => ftOpenReview(test.id, c.incorrect ? 'incorrect' : c.skipped ? 'skipped' : 'all');
  document.getElementById('ft-retry').onclick = () => ftRetry(test.id);
  document.getElementById('review-list').innerHTML =
    '<p class="muted small ft-review-hint">Every question, with your answer, the correct answer, the full explanation and your time, is in the full review.</p>';
}

function ftGetTest(id) { return load(KEY.fullTests, []).find(t => t.id === id) || null; }
function ftRetry(id) {
  const test = ftGetTest(id);
  if (!test) return;
  const missed = ftCounts(test).missed;
  if (!missed.length) { notify('No mistakes to retry. Nice work!'); return; }
  startQuestionSet(missed, { label: 'Full test mistakes', source: 'fulltest' });
}

// ---------- review screen ----------
let ftReview = { id: null, status: 'all', skill: 'all', diff: 'all' };

function ftOpenReview(id, status = 'all') {
  const test = ftGetTest(id);
  if (!test) { notify('This test review is no longer saved.'); return; }
  ftReview = { id, status, skill: 'all', diff: 'all' };
  ftRenderReview(test);
  go('screen-test-review');
}

function ftRenderReview(test) {
  const scr = document.getElementById('screen-test-review');
  const c = ftCounts(test);
  const skills = new Map();
  test.modules.forEach(m => m.items.forEach(it => {
    const q = questionById.get(it.id);
    if (q) skills.set(q.topic, skillName(q.topic));
  }));
  const d = new Date(test.when);
  const chip = (k, label, n) => `<button class="sf-btn${ftReview.status === k ? ' active' : ''}" data-ftf="${k}">${label} (${n})</button>`;
  scr.innerHTML = `
    <h2>Practice test review</h2>
    <p class="muted small">${d.toLocaleDateString()} · ${test.score} of ${test.total} correct${test.estimate.total
      ? ` · estimated ${test.estimate.total.low}–${test.estimate.total.high} (not an official score)` : ''}</p>
    <div class="ft-filters">
      <div class="ft-chips">${chip('all', 'All', c.all)}${chip('incorrect', 'Incorrect', c.incorrect)}${chip('skipped', 'Skipped', c.skipped)}${chip('marked', 'Marked for review', c.marked)}</div>
      <div class="ft-selects">
        <select id="ft-f-skill" aria-label="Filter by skill"><option value="all">All skills</option>
          ${[...skills].sort((a, b) => a[1].localeCompare(b[1])).map(([k, n]) =>
            `<option value="${escapeHtml(k)}"${ftReview.skill === k ? ' selected' : ''}>${escapeHtml(n)}</option>`).join('')}</select>
        <select id="ft-f-diff" aria-label="Filter by difficulty"><option value="all">All difficulties</option>
          ${[1, 2, 3].map(v => `<option value="${v}"${String(ftReview.diff) === String(v) ? ' selected' : ''}>${FT_DIFF[v]}</option>`).join('')}</select>
      </div>
    </div>
    <div class="ft-review-actions">
      <button class="btn small" id="ft-review-retry" ${c.missed.length ? '' : 'disabled'}>Retry my mistakes (${c.missed.length})</button>
    </div>
    <div id="ft-review-body"></div>`;
  scr.querySelectorAll('[data-ftf]').forEach(b => {
    b.onclick = () => { ftReview.status = b.dataset.ftf; ftRenderReview(test); };
  });
  document.getElementById('ft-f-skill').onchange = e => { ftReview.skill = e.target.value; ftRenderReviewBody(test); };
  document.getElementById('ft-f-diff').onchange = e => { ftReview.diff = e.target.value; ftRenderReviewBody(test); };
  document.getElementById('ft-review-retry').onclick = () => ftRetry(test.id);
  ftRenderReviewBody(test);
}

function ftItemStatus(q, it) {
  if (it.given == null) return 'skipped';
  return isCorrectAnswer(q, it.given) ? 'correct' : 'incorrect';
}

function ftRenderReviewBody(test) {
  const body = document.getElementById('ft-review-body');
  const f = ftReview;
  let shown = 0, missing = 0;
  const groups = test.modules.map(m => {
    const items = m.items.map((it, i) => {
      const base = questionById.get(it.id);
      if (!base) { missing += 1; return ''; }
      const st = ftItemStatus(base, it);
      if (f.status === 'incorrect' && st !== 'incorrect') return '';
      if (f.status === 'skipped' && st !== 'skipped') return '';
      if (f.status === 'marked' && !it.flag) return '';
      if (f.skill !== 'all' && base.topic !== f.skill) return '';
      if (f.diff !== 'all' && ftDiff(base) !== Number(f.diff)) return '';
      shown += 1;
      return ftItemHtml(ftApplyMap(base, it.map), it, i, st);
    }).join('');
    if (!items) return '';
    return `<section class="ft-mod-group">
      <h3>${escapeHtml(m.label)} <span class="ft-route ${m.route || 'mixed'}">${m.route ? FT_ROUTE[m.route] : 'Mixed'}</span>
        <small class="muted">${m.score}/${m.total} correct · ${fmtDuration(m.durationMs)}${m.timeUp ? ' · time ran out' : ''}</small></h3>
      ${items}</section>`;
  }).join('');
  body.innerHTML = (groups || '<p class="muted ft-empty">Nothing matches these filters.</p>') +
    (missing ? `<p class="muted small">${missing} question${missing === 1 ? ' is' : 's are'} no longer in the question bank and can't be shown.</p>` : '');
  body.querySelectorAll('.ft-choices').forEach(el => renderMath(el, { tallFractions: true }));
  renderMath(body);
}

function ftItemHtml(q, it, i, status) {
  const shownAns = ftToShown(q, it.given);
  const statusText = { correct: 'Correct', incorrect: 'Incorrect', skipped: 'Skipped' }[status];
  let answerHtml;
  if (isFreeResponse(q)) {
    const accepts = (q.accept || []).filter(a => String(a) !== String(q.answer));
    answerHtml = `<div class="ft-fr">
      <div>Your answer: <strong class="${status}">${shownAns == null ? '—' : escapeHtml(String(shownAns))}</strong></div>
      <div>Correct answer: <strong>${escapeHtml(String(q.answer))}</strong>${accepts.length ? ` <span class="muted">(also accepted: ${accepts.map(a => escapeHtml(String(a))).join(', ')})</span>` : ''}</div></div>`;
  } else {
    answerHtml = '<ul class="ft-choices">' + ['A', 'B', 'C', 'D'].filter(l => q.choices[l] != null).map(l => {
      const isAns = l === q.answer, isMine = l === shownAns;
      const cls = isAns ? 'is-correct' : isMine ? 'is-wrong' : '';
      const tag = isAns && isMine ? 'Your answer · Correct' : isAns ? 'Correct answer' : isMine ? 'Your answer' : '';
      return `<li class="${cls}"><span class="letter">${l}</span><span class="ctxt">${escapeHtml(q.choices[l])}</span>${tag ? `<span class="ft-tag">${tag}</span>` : ''}</li>`;
    }).join('') + '</ul>';
  }
  return `<article class="review-item ft-item ${status === 'skipped' ? 'unanswered' : status}">
    <div class="ft-item-head">
      <span class="ft-qnum">Q${i + 1}</span>
      <span class="ft-status ${status}">${statusText}</span>
      <span class="ft-chip">${escapeHtml(skillName(q.topic))}</span>
      <span class="ft-chip diff d${ftDiff(q)}">${FT_DIFF[ftDiff(q)]}</span>
      <span class="ft-time" title="Time spent on this question"><svg class="i s" aria-hidden="true"><use href="#i-clock"/></svg>${ftSec(it.ms)}</span>
      ${it.flag ? '<span class="ft-flag"><svg class="i s" aria-hidden="true"><use href="#i-bookmark"/></svg>Marked for review</span>' : ''}
    </div>
    ${q.passage ? `<div class="q-passage ft-passage">${renderRichText(q.passage)}</div>` : ''}
    <div class="ft-prompt">${renderRichText(q.prompt)}</div>
    ${answerHtml}
    <details class="ft-expl"${status === 'correct' ? '' : ' open'}><summary>Explanation</summary>
      <div class="review-expl">${explanationHtml(q)}</div></details>
  </article>`;
}

// ---------- non-full results: "Incorrect only" toggle ----------
function ftRenderReviewToggle(s) {
  const tools = document.getElementById('results-review-tools');
  const list = document.getElementById('review-list');
  if (!tools || !list) return;
  const items = [...list.querySelectorAll('.review-item')];
  const wrong = items.filter(el => !el.classList.contains('correct')).length;
  if (!items.length) { tools.innerHTML = ''; return; }
  tools.innerHTML = `<div class="ft-review-toggle">
    <button class="sf-btn active" data-rf="all">All (${items.length})</button>
    <button class="sf-btn" data-rf="wrong">Incorrect only (${wrong})</button></div>`;
  tools.querySelectorAll('[data-rf]').forEach(b => {
    b.onclick = () => {
      tools.querySelectorAll('[data-rf]').forEach(x => x.classList.toggle('active', x === b));
      const only = b.dataset.rf === 'wrong';
      items.forEach(el => { el.hidden = only && el.classList.contains('correct'); });
    };
  });
}

// ---------- resume ----------
function ftClearProgress() { removeKey(KEY.fullTestProgress); }
function ftSaveProgress() {
  const st = fullSatState;
  if (!st || (st.phase !== 'module' && st.phase !== 'break')) return;
  const snap = {
    v: 1, id: st.id, startedAt: st.startedAt, plan: st.plan, current: st.current, routes: st.routes,
    results: st.results, usedIds: [...st.usedIds], phase: st.phase, breakStartedAt: st.breakStartedAt || null,
    savedAt: Date.now(),
  };
  const s = currentSession;
  if (st.phase === 'module' && s && s.kind === 'full' && s.moduleIdx === st.current) {
    const now = Date.now();
    const times = s.times.slice();
    times[s.idx] = (times[s.idx] || 0) + (now - (s._qStart || now));
    snap.module = {
      items: s.questions.map((q, i) => ({ id: q.id, map: ftMapStr(q), given: ftToOrig(q, s.answers[i]), ms: Math.round(times[i] || 0), flag: s.flagged.has(i) ? 1 : 0 })),
      idx: s.idx, maxIdx: s.maxIdx || s.idx, durationMs: s.durationMs,
      remainingMs: Math.max(0, s.deadline - now), elapsedMs: now - s.startedAt,
    };
  }
  try { save(KEY.fullTestProgress, snap); } catch (e) { console.warn('[fulltest] could not save progress', e); }
}

function ftResumeFullSat() {
  const snap = load(KEY.fullTestProgress, null);
  if (!snap || !Array.isArray(snap.plan)) { ftClearProgress(); return; }
  fullSatState = {
    id: snap.id, startedAt: snap.startedAt, plan: snap.plan, current: snap.current, routes: snap.routes || {},
    results: snap.results || [], usedIds: new Set(snap.usedIds || []), phase: snap.phase,
    breakStartedAt: snap.breakStartedAt ? Date.now() : null,
  };
  if (snap.phase === 'break' || !snap.module) {
    fullSatState.phase = 'break';
    if (fullSatState.current >= fullSatState.plan.length) { showFullSatResults(); return; }
    ftGo('screen-module-break');
    ftRenderBreak();
    return;
  }
  const m = snap.module;
  const items = m.items.filter(it => questionById.has(it.id));
  if (!items.length) { startFullSatModule(snap.current); return; }
  const qs = items.map(it => ftApplyMap(questionById.get(it.id), it.map));
  const now = Date.now();
  const flagged = new Set();
  items.forEach((it, i) => { if (it.flag) flagged.add(i); });
  currentSession = {
    mode: 'test', kind: 'full', moduleLabel: ftLabel(fullSatState.plan[snap.current]), moduleIdx: snap.current,
    questions: qs, answers: items.map((it, i) => ftToShown(qs[i], it.given)),
    times: items.map(it => it.ms || 0), flagged,
    idx: Math.min(m.idx || 0, qs.length - 1), maxIdx: Math.min(m.maxIdx || 0, qs.length - 1),
    startedAt: now - (m.elapsedMs || 0), durationMs: m.durationMs,
    deadline: now + (m.remainingMs || 0), _qStart: now,
  };
  fullSatState.phase = 'module';
  if (!(m.remainingMs > 0)) { showModuleBreak(); return; }   // time had already run out
  ftGo('screen-quiz');
  renderQuiz();
  startTimer();
  ftSaveProgress();
}

function ftRenderResumeCard() {
  const host = document.getElementById('screen-test-setup');
  if (!host) return;
  let card = document.getElementById('ft-resume-card');
  const snap = load(KEY.fullTestProgress, null);
  if (!snap || !Array.isArray(snap.plan)) { if (card) card.remove(); return; }
  if (!card) {
    card = document.createElement('div');
    card.id = 'ft-resume-card';
    card.className = 'ft-resume-card';
    host.insertBefore(card, host.querySelector('.test-options'));
  }
  const mod = snap.plan[Math.min(snap.current, snap.plan.length - 1)];
  let where;
  if (snap.phase === 'module' && snap.module) {
    const answered = snap.module.items.filter(it => it.given != null).length;
    where = `${ftLabel(mod)} · question ${(snap.module.idx || 0) + 1} of ${snap.module.items.length} · ${answered} answered · ${ftClock(snap.module.remainingMs)} left`;
  } else {
    where = snap.current < snap.plan.length ? `Between modules · next: ${ftLabel(mod)}` : 'All modules done';
  }
  card.innerHTML = `<div><strong>Resume your practice test</strong>
      <div class="muted small">${escapeHtml(where)}</div>
      ${snap.phase === 'module' && snap.module ? '<div class="muted small">The timer was paused while you were away.</div>' : ''}</div>
    <div class="ft-resume-btns"><button class="btn primary" id="ft-resume">Resume</button>
      <button class="btn small" id="ft-discard">Discard</button></div>`;
  document.getElementById('ft-resume').onclick = ftResumeFullSat;
  document.getElementById('ft-discard').onclick = async () => {
    if (!await askConfirm({ title: 'Discard this practice test?', body: 'Your answers so far are deleted. This can\'t be undone.', ok: 'Discard', cancel: 'Keep it' })) return;
    ftClearProgress();
    if (fullSatState && fullSatState.phase !== 'done') fullSatState = null;
    ftRenderResumeCard();
  };
}

// ---------- navigation helpers ----------
// Keeps the back stack short: quiz / break / pre-review screens of the test never pile up.
function ftGo(id) {
  const transient = ['screen-quiz', 'screen-module-break', 'screen-pre-review'];
  while (screenStack.length > 1 && transient.includes(screenStack[screenStack.length - 1])) screenStack.pop();
  go(id);
}
function ftInModule() {
  return !!(fullSatState && fullSatState.phase === 'module' && currentSession && currentSession.kind === 'full');
}

// Leaving the test (header back, exit button, menu) pauses it: save, stop the clock, drop state.
on('screen:shown', id => {
  const st = fullSatState;
  if (st && (st.phase === 'module' || st.phase === 'break')) {
    const ok = st.phase === 'module' ? ['screen-quiz', 'screen-pre-review'] : ['screen-module-break', 'screen-results'];
    if (!ok.includes(id)) {
      if (st.phase === 'module') recordElapsed();
      ftSaveProgress();
      stopTimer();
      clearInterval(ftBreakTimer);
      fullSatState = null;
    }
  }
  if (id === 'screen-test-setup') ftRenderResumeCard();
  if (id === 'screen-pre-review') {
    const full = ftInModule();
    const btn = document.getElementById('pre-review-submit');
    if (btn) btn.textContent = full ? 'Submit Module' : 'Submit Section';
  }
  if (id === 'screen-history') ftPruneSaved();
});

on('question:rendered', ({ session }) => {
  if (session.kind !== 'full') return;
  const finish = document.getElementById('quiz-finish');
  if (finish) finish.textContent = 'End Module';
  if (ftInModule()) ftSaveProgress();
});

on('results:shown', ({ session }) => {
  if (session && session.kind === 'full' && session.fullTestId) return;   // rendered by ftRenderResults
  const est = document.getElementById('results-estimate');
  if (est) est.innerHTML = '';
  ftRenderReviewToggle(session);
});

// ---------- history: "Review" on saved full tests ----------
function ftPruneSaved() {
  const whens = new Set(getHistory().map(h => h.when));
  const saved = load(KEY.fullTests, []);
  const kept = saved.filter(t => whens.has(t.id));
  if (kept.length !== saved.length) save(KEY.fullTests, kept);
}
function ftDecorateHistory() {
  const list = document.getElementById('history-list');
  if (!list) return;
  const saved = new Map(load(KEY.fullTests, []).map(t => [t.id, t]));
  list.querySelectorAll('.history-item:not([data-ft-done])').forEach(item => {
    item.dataset.ftDone = '1';
    const del = item.querySelector('.delete-history-btn[data-when]');
    const test = del && saved.get(Number(del.dataset.when));
    if (!test) return;
    const info = item.firstElementChild;
    if (info && test.estimate && test.estimate.total) {
      const est = document.createElement('div');
      est.className = 'history-item-meta ft-hist-est';
      est.textContent = `Estimated ${test.estimate.total.low}–${test.estimate.total.high} (not an official score)`;
      info.appendChild(est);
    }
    const btn = document.createElement('button');
    btn.className = 'btn small ft-hist-review';
    btn.textContent = 'Review';
    btn.onclick = () => ftOpenReview(test.id, 'all');
    item.insertBefore(btn, del);
  });
}

// ---------- wiring ----------
registerScreen('test-review', 'Test Review');

document.addEventListener('DOMContentLoaded', () => {
  const list = document.getElementById('history-list');
  if (list) new MutationObserver(ftDecorateHistory).observe(list, { childList: true });
});

// Leaving a module mid-way (the X) asks first. Progress is saved, so it says the test can be resumed.
document.addEventListener('click', async e => {
  if (!e.target.closest || !e.target.closest('#quiz-exit-btn') || !ftInModule()) return;
  e.stopImmediatePropagation();
  e.preventDefault();
  const s = currentSession;
  const answered = s ? s.answers.filter(a => a != null).length : 0;
  const ok = await askConfirm({
    title: 'Leave this module?',
    body: `Your ${answered} answer${answered === 1 ? '' : 's'}, your marked questions and the time left are saved, and the timer stops. ` +
      'Resume it from Full Practice Test on Home.',
    ok: 'Leave and save', cancel: 'Keep going',
  });
  if (ok && ftInModule()) back();
}, true);

// Save progress after every answer / navigation / flag, and periodically for the timer.
['click', 'input', 'change'].forEach(evt => document.addEventListener(evt, () => { if (ftInModule()) ftSaveProgress(); }));
setInterval(() => { if (ftInModule()) ftSaveProgress(); }, 5000);
window.addEventListener('pagehide', () => { if (ftInModule()) { ftSaveProgress(); } });
document.addEventListener('visibilitychange', () => { if (document.hidden && ftInModule()) ftSaveProgress(); });
