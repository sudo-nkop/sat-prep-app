// Conti's Review — single-file app logic
// Data: data/questions.json
// Storage: localStorage under namespace "sat-app:*"

const KEY = {
  stats: 'sat-app:stats',
  history: 'sat-app:history',
  settings: 'sat-app:settings',
  lastOpen: 'sat-app:lastOpen',
  imported: 'sat-app:imported',
  seen: 'sat-app:seen',
  mastered: 'sat-app:mastered',
  deleted: 'sat-app:deleted',
  questionLog: 'sat-app:question-log',
  openSet: 'sat-app:open-set',   // answers of the practice or Endless set on screen; never synced
};

const APP_NAME = (window.APP_CONFIG && window.APP_CONFIG.appName) || 'Conti\'s Review';

const DEFAULT_SETTINGS = { reminderHours: 24, theme: 'light', accentColor: '' };
// Sunrise accent per theme; a custom accent from Settings replaces it (see applyAccentColor).
const DEFAULT_ACCENT = { light: '#b9412a', dark: '#ff9374' };

// ---------- state ----------
let allQuestions = [];
let cheatsheets = [];
let currentSession = null; // { mode, questions, answers, flagged, idx, startedAt, durationMs }
let fullSatState = null;
let timerHandle = null;
let deferredInstallPrompt = null;

let skillTaxonomy = { domains: {}, skills: {} };
let questionById = new Map();

// ---------- v2 extension hooks ----------
// Feature modules in js/*.js subscribe with on(event, fn). Events:
//   'questions:loaded'  ()                       bank + taxonomy ready
//   'screen:shown'      (screenId)               after go() switches screens
//   'home:refresh'      ()                       home screen re-rendered
//   'session:finished'  ({ session, record, rows }) a practice/test/endless session was saved
//   'results:shown'     ({ session })            results screen populated
//   'question:rendered' ({ session, question })  a quiz question was drawn
const _hooks = {};
function on(evt, fn) { (_hooks[evt] = _hooks[evt] || []).push(fn); }
function emit(evt, payload) {
  (_hooks[evt] || []).forEach(fn => { try { fn(payload); } catch (e) { console.error('[hook ' + evt + ']', e); } });
}
// Human-readable skill / domain names from data/skills.json (falls back to the slug).
function skillName(topic) {
  const sk = skillTaxonomy.skills[topic];
  return sk ? sk.name : String(topic || '').replace(/-/g, ' ');
}
function domainName(domain) {
  const d = skillTaxonomy.domains[domain];
  return d ? d.name : String(domain || '').replace(/-/g, ' ');
}
function sectionName(section) { return section === 'math' ? 'Math' : 'Reading & Writing'; }

// ---------- storage helpers ----------
// Storage can be blocked outright (an opaque-origin sandboxed iframe, strict privacy settings):
// reading window.localStorage then throws, which used to stop the app before it loaded the
// questions. Fall back to an in-memory store so the app works for this visit.
(function () {
  try { window.localStorage.getItem('sat-app:probe'); return; } catch (e) { /* blocked */ }
  const data = new Map();
  const mem = {
    getItem: k => (data.has(String(k)) ? data.get(String(k)) : null),
    setItem: (k, v) => { data.set(String(k), String(v)); },
    removeItem: k => { data.delete(String(k)); },
    clear: () => data.clear(),
    key: i => [...data.keys()][i] ?? null,
    get length() { return data.size; },
  };
  try { Object.defineProperty(window, 'localStorage', { configurable: true, value: mem }); window.__storageBlocked = true; } catch (e) { /* leave as is */ }
})();

// A stored value of the wrong shape (an old version, a hand edit, a bad import) counts as missing:
// an array fallback needs an array, an object fallback a plain object.
function load(key, fallback) {
  let v;
  try { v = JSON.parse(localStorage.getItem(key)); } catch { return fallback; }
  if (v == null) return fallback;
  if (Array.isArray(fallback) && !Array.isArray(v)) return fallback;
  if (fallback && typeof fallback === 'object' && !Array.isArray(fallback) && (typeof v !== 'object' || Array.isArray(v))) return fallback;
  return v;
}
// Never throws. When storage is full it drops the oldest quarter of the question log (the
// biggest key) and tries again; if that isn't enough it tells the student once per visit.
let _storageWarned = false;
function save(key, val) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch (e) {
      const full = e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014);
      if (!full) break;
      if (key === KEY.questionLog && Array.isArray(val) && val.length > 100) { val = val.slice(Math.floor(val.length / 4)); continue; }
      const log = load(KEY.questionLog, []);
      if (key === KEY.questionLog || log.length <= 100) break;
      try { localStorage.setItem(KEY.questionLog, JSON.stringify(log.slice(Math.floor(log.length / 4)))); } catch { break; }
    }
  }
  console.warn('[storage] could not save', key);
  if (!_storageWarned && typeof notify === 'function') {
    _storageWarned = true;
    notify('Your device storage is full, so some progress could not be saved. Free up space or export your history.', 8000);
  }
  return false;
}
function removeKey(key) { try { localStorage.removeItem(key); } catch {} }

function getSettings() { return { ...DEFAULT_SETTINGS, ...load(KEY.settings, {}) }; }
function getStats() { return load(KEY.stats, { answered: 0, correct: 0, streak: 0, lastDay: null }); }
function getHistory() { return load(KEY.history, []); }
// Derives the scoreboard (questions answered + accuracy) from the history list plus the
// logged questions of sessions that are no longer in it (it keeps the newest 50), so the
// totals keep growing and still follow a deleted session or a cleared history.
function computeScoreboard() {
  const hist = getHistory();
  let answered = hist.reduce((sum, h) => sum + (h.total || 0), 0);
  let correct = hist.reduce((sum, h) => sum + (h.score || 0), 0);
  const listed = new Set(hist.map(h => h.when));
  getQuestionLog().forEach(r => {
    if (!r || listed.has(r.sid)) return;
    answered += 1;
    if (r.result === 'Correct') correct += 1;
  });
  const accuracy = answered ? Math.round((correct / answered) * 100) : null;
  return { answered, correct, accuracy };
}
// Question log v2: one compact object per answered question. Question text is
// NOT stored (it is looked up from the bank on export) so long passages don't
// blow the localStorage quota.
//   { sid, t, mode, id, section, topic, difficulty, given, result, sec, total }
//   result is 'Correct' | 'Incorrect' | 'Skipped'
function getQuestionLog() {
  const raw = load(KEY.questionLog, []);
  if (raw.length && Array.isArray(raw[0])) {
    // migrate v1 array rows
    const migrated = raw.map(r => ({ sid: r[0], t: Date.parse(r[1]) || r[0], mode: r[2], id: r[3], section: r[4],
      topic: r[5], difficulty: r[6], given: r[13], result: r[14], sec: r[15], total: r[16] }));
    save(KEY.questionLog, migrated);
    return migrated;
  }
  return raw;
}
function questionLogRows(sessionId, when, mode, questions, answers, times, sessionTotalMs) {
  const totalSec = Math.round((sessionTotalMs ?? (times || []).reduce((a, b) => a + b, 0)) / 1000);
  const t = Date.parse(when) || sessionId;
  return questions.map((q, i) => {
    const ans = answers[i] == null ? '' : String(answers[i]);
    // Store the ORIGINAL letter (pre-shuffle) so the row is meaningful later.
    let given = ans;
    if (ans && q.letterMap) {
      const orig = Object.keys(q.letterMap).find(k => q.letterMap[k] === ans);
      if (orig) given = orig;
    }
    return { sid: sessionId, t, mode, id: q.id, section: q.section, topic: q.topic, difficulty: q.difficulty,
      given, result: !ans ? 'Skipped' : isCorrectAnswer(q, ans) ? 'Correct' : 'Incorrect',
      sec: Math.round(((times && times[i]) || 0) / 1000), total: totalSec };
  });
}
function appendQuestionLog(...args) {
  const rows = questionLogRows(...args);
  addLogRows(rows);
  return rows;
}
function addLogRows(rows) {
  const log = getQuestionLog();
  log.push(...rows);
  // keep newest 20000 rows to stay within localStorage limits
  save(KEY.questionLog, log.length > 20000 ? log.slice(log.length - 20000) : log);
}

// ---------- the set on screen, kept until it is finished ----------
// Practice and Endless reach History only through finishQuiz(). The submitted answers are also kept
// here, so a closed tab or a phone that kills the app doesn't lose them.
function saveOpenSet(s) {
  const idx = Object.keys(s._reviewed || {}).map(Number).sort((a, b) => a - b);
  const pick = arr => idx.map(i => arr[i]);
  const ms = pick(s.times).reduce((a, b) => a + (b || 0), 0);
  const rows = questionLogRows(s.startedAt, new Date().toISOString(), s.mode === 'endless' ? 'Endless' : 'Practice',
    pick(s.questions), pick(s.answers), pick(s.times), ms);
  const open = { startedAt: s.startedAt, mode: s.mode, source: s.source || null, planDate: s.planDate || null,
    setSize: s.questions.length, durationMs: ms, rows };
  try { localStorage.setItem(KEY.openSet, JSON.stringify(open)); } catch { /* full: the set is still saved when it ends */ }
}
// At start-up: saves a set that was cut off as a finished one.
function recoverOpenSet() {
  const s = load(KEY.openSet, null);
  removeKey(KEY.openSet);
  if (!s || !Array.isArray(s.rows) || !s.rows.length) return;
  forgetRecovered(s.startedAt);
  const record = { when: s.startedAt, mode: s.mode, kind: null, source: s.source,
    score: s.rows.filter(r => r.result === 'Correct').length, total: s.rows.length, durationMs: s.durationMs };
  save(KEY.history, [record, ...getHistory()].slice(0, 50));
  addLogRows(s.rows);
  emit('session:finished', { session: s, record, rows: s.rows });
}
// A second tab may have recovered a set that is still open in this one.
function forgetRecovered(startedAt) {
  const hist = getHistory();
  if (!hist.some(h => h.when === startedAt)) return;
  save(KEY.history, hist.filter(h => h.when !== startedAt));
  save(KEY.questionLog, getQuestionLog().filter(r => r.sid !== startedAt));
}
// Drops everything but the submitted questions. False if there are none.
function keepAnswered(s) {
  const idx = Object.keys(s._reviewed || {}).map(Number).sort((a, b) => a - b);
  if (!idx.length) return false;
  s.setSize = s.questions.length;
  s.questions = idx.map(i => s.questions[i]);
  s.answers = idx.map(i => s.answers[i]);
  s.times = idx.map(i => s.times[i]);
  s.flagged = new Set();
  s._reviewed = Object.fromEntries(idx.map((_, j) => [j, true]));
  s.idx = s.questions.length - 1;
  return true;
}

// Rolls elapsed time on the currently displayed question into s.times,
// then resets the clock. Call before any change to s.idx.
function recordElapsed() {
  const s = currentSession;
  if (!s || !s.times) return;
  const now = Date.now();
  // After an answer is submitted in practice/endless, time spent reading the
  // explanation is not answer time, so stop the per-question clock.
  if (!(s.mode !== 'test' && s._reviewed && s._reviewed[s.idx])) {
    s.times[s.idx] = (s.times[s.idx] || 0) + (now - (s._qStart || now));
  }
  s._qStart = now;
}
function fmtDuration(ms) {
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60), sec = totalSec % 60;
  return `${min}m ${sec}s`;
}
function getSeenIds() { return new Set(load(KEY.seen, [])); }
function addSeenIds(ids) {
  const seen = getSeenIds();
  ids.forEach(id => { if (id) seen.add(id); });
  save(KEY.seen, [...seen]);
}
function getMasteredIds() { return new Set(load(KEY.mastered, [])); }
function addMasteredIds(ids) {
  const mastered = getMasteredIds();
  ids.forEach(id => { if (id) mastered.add(id); });
  save(KEY.mastered, [...mastered]);
}

// ---------- navigation ----------
const screens = ['home', 'practice-setup', 'test-setup', 'endless-setup', 'quiz', 'results', 'cheatsheets', 'history', 'settings', 'import', 'module-break', 'pre-review'];
const screenStack = ['screen-home'];
const SCREEN_TITLES = {
  'screen-home': APP_NAME,
  'screen-practice-setup': 'Practice',
  'screen-test-setup': 'Timed tests',
  'screen-endless-setup': 'Endless Mode',
  'screen-results': 'Results',
  'screen-cheatsheets': 'Cheatsheets',
  'screen-history': 'History',
  'screen-settings': 'Settings',
  'screen-import': 'Import Questions',
  'screen-module-break': 'Module Complete',
  'screen-pre-review': 'Review Answers',
};
// Feature modules call registerScreen('insights', 'Your Weak Spots') for <section id="screen-insights">.
function registerScreen(name, title) {
  if (!screens.includes(name)) screens.push(name);
  if (title) SCREEN_TITLES['screen-' + name] = title;
}

function go(id, push = true) {
  screens.forEach(s => {
    const el = document.getElementById('screen-' + s);
    if (el) el.hidden = ('screen-' + s) !== id;
  });
  if (push) screenStack.push(id);
  document.getElementById('back-btn').hidden = screenStack.length <= 1;
  const quizTitle = currentSession?.mode === 'test' ? 'Test' : currentSession?.mode === 'endless' ? 'Endless' : 'Practice';
  const title = id === 'screen-quiz' ? quizTitle : (SCREEN_TITLES[id] || APP_NAME);
  document.getElementById('page-title').textContent = title;
  // The top bar already names the screen; a heading that repeats it stays for screen readers only.
  const heading = document.querySelector(`#${id} > h2:first-child`);
  if (heading) heading.classList.toggle('sr-only', heading.textContent.trim().toLowerCase() === title.toLowerCase());
  if (id === 'screen-home') refreshHome();
  window.scrollTo(0, 0);
  emit('screen:shown', id);
  syncBackGuard();
}

// ---------- browser / hardware back ----------
// One extra history entry stands in for the whole in-app stack. The browser's (or Android's)
// back button pops it; we then do what the on-screen back would do, and put the entry back
// while there is still somewhere to go back to. On Home the next press leaves the app as usual.
let _backGuard = false, _droppingGuard = false;
function syncBackGuard() {
  const want = screenStack.length > 1;
  try {
    if (want && !_backGuard && !_droppingGuard) { history.pushState({ daybreak: 1 }, ''); _backGuard = true; }
    else if (!want && _backGuard && !_droppingGuard) { _droppingGuard = true; history.back(); }
  } catch { _droppingGuard = false; }
}
function handleBrowserBack() {
  const shown = sel => { const el = document.querySelector(sel); return el && !el.hidden; };
  const dlg = document.querySelector('dialog[open]');   // confirm sheet, paywall sheet
  if (dlg) { dlg.dispatchEvent(new Event('cancel', { cancelable: true })) && dlg.close('cancel'); return; }
  if (shown('#report-overlay')) { document.querySelector('#report-overlay [data-report-close]')?.click(); return; }
  if (shown('#search-overlay')) { closeSearch(); return; }
  if (shown('#nav-overlay')) { hideNavigator(); return; }
  if (shown('#ref-panel')) { document.getElementById('ref-close').click(); return; }
  if (document.body.classList.contains('calc-open')) { document.getElementById('calc-close').click(); return; }
  const top = screenStack[screenStack.length - 1];
  // In a quiz the X asks before leaving a test (and saves a full test), so go through it.
  if (top === 'screen-quiz' && currentSession) { document.getElementById('quiz-exit-btn').click(); return; }
  back();
}
window.addEventListener('popstate', () => {
  if (_droppingGuard) { _droppingGuard = false; _backGuard = false; syncBackGuard(); return; }
  _backGuard = false;
  if (screenStack.length > 1) handleBrowserBack();
  syncBackGuard();
});
function back() {
  // An open cheatsheet goes back to the list of cheatsheets first.
  if (screenStack[screenStack.length - 1] === 'screen-cheatsheets' && !document.getElementById('cheatsheet-content').hidden) {
    renderCheatsheets();
    document.getElementById('page-title').textContent = SCREEN_TITLES['screen-cheatsheets'];
    window.scrollTo(0, 0);
    return;
  }
  if (screenStack[screenStack.length - 1] === 'screen-pre-review' && currentSession) {
    document.getElementById('pre-review-back').click();
    return;
  }
  if (screenStack.length > 1) {
    if (screenStack[screenStack.length - 1] === 'screen-quiz' && currentSession) {
      const visitedIds = currentSession.questions
        .slice(0, (currentSession.maxIdx ?? currentSession.idx) + 1)
        .map(q => q.id);
      addSeenIds(visitedIds);
    }
    screenStack.pop();
    go(screenStack[screenStack.length - 1], false);
  }
}

// ---------- data load ----------
// Imported questions can come from a backup file someone else made, and these fields go into the
// page's HTML as they are, so only known values pass. Everything else is escaped where it is shown.
function cleanImported(list) {
  return (Array.isArray(list) ? list : []).filter(q => q && typeof q === 'object' && q.id != null && q.prompt &&
    (!q.choices || ['A', 'B', 'C', 'D'].includes(q.answer))).map(q => ({
    ...q,
    id: String(q.id),
    prompt: String(q.prompt),
    section: q.section === 'math' ? 'math' : 'rw',
    topic: String(q.topic || 'general'),
    difficulty: [1, 2, 3].includes(Number(q.difficulty)) ? Number(q.difficulty) : 2,
  }));
}
async function loadQuestions() {
  try {
    const tr = await fetch('data/skills.json', { cache: 'no-cache' });
    if (tr.ok) skillTaxonomy = await tr.json();
  } catch {}
  const res = await fetch('data/questions.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error('Failed to load questions');
  const data = await res.json();
  const imported = cleanImported(load(KEY.imported, []));
  const deletedIds = new Set(load(KEY.deleted, []));
  allQuestions = [...data.questions, ...imported].filter(q => !deletedIds.has(q.id));
  questionById = new Map(allQuestions.map(q => [q.id, q]));
  populateTopicFilter();
  populateEndlessTopicFilter();
  const hint = document.getElementById('search-results');
  if (hint) hint.innerHTML = `<p class="search-hint muted small">Search across ${allQuestions.length} questions by keyword, topic, or phrase.</p>`;
  emit('questions:loaded');
}

function getSelectedDifficulties() {
  const active = [...document.querySelectorAll('#practice-difficulty .diff-btn.active')];
  if (active.length === 0 || active.length === 3) return 'all';
  return new Set(active.map(b => Number(b.dataset.diff)));
}

function updateUnseenLabel() {
  const el = document.getElementById('unseen-count-label');
  if (!el) return;
  const section = document.getElementById('practice-section').value;
  const topic   = document.getElementById('practice-topic').value;
  const diffs   = getSelectedDifficulties();
  const masteredIds = getMasteredIds();
  const pool = allQuestions.filter(q =>
    (section === 'all' || q.section === section) &&
    (topic   === 'all' || q.topic   === topic)   &&
    (diffs   === 'all' || diffs.has(q.difficulty))
  );
  const available = pool.filter(q => !masteredIds.has(q.id)).length;
  el.textContent = pool.length === 0
    ? 'No questions match these filters.'
    : `${available} question${available !== 1 ? 's' : ''} available (${pool.length} total)`;
}

function populateTopicFilter() {
  const sel = document.getElementById('practice-topic');
  const sectionSel = document.getElementById('practice-section');
  function refresh() {
    const sec = sectionSel.value;
    const topics = new Set();
    allQuestions.forEach(q => {
      if (sec === 'all' || q.section === sec) topics.add(q.topic);
    });
    sel.innerHTML = '<option value="all">All topics</option>' +
      [...topics].sort((a, b) => skillName(a).localeCompare(skillName(b))).map(t => `<option value="${escapeHtml(t)}">${escapeHtml(skillName(t))}</option>`).join('');
    updateUnseenLabel();
  }
  // Called again after imports/deletes: register the listener once, not once per call.
  if (!sectionSel.dataset.wired) { sectionSel.dataset.wired = '1'; sectionSel.addEventListener('change', () => populateTopicFilter()); }
  refresh();
}

// ---------- practice / test ----------
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function isFreeResponse(q) { return q.type === 'free-response' || !q.choices; }

function isCorrectAnswer(q, given) {
  if (given == null) return false;
  const a = String(given).trim();
  const b = String(q.answer).trim();
  if (a === b) return true;
  if (!isFreeResponse(q)) return false;
  return numberReadings(a).some(r => {
    const na = parseNumeric(r);
    if (Number.isNaN(na)) return false;
    return [b, ...(q.accept || [])].some(t => {
      const key = String(t).trim(), nt = parseNumeric(key);
      return !Number.isNaN(nt) && (Math.abs(na - nt) < 1e-9 || (key.includes('/') && isCutDecimal(r, nt)));
    });
  });
}
// What the student may mean by a typed number. "1,200" is 1200 or, where the comma marks decimals,
// 1.2, so both readings count. Phones and pasted text also use other minus signs.
function numberReadings(str) {
  const t = str.replace(/[\u2010-\u2015\u2212]/g, '-');
  if (!t.includes(',')) return [t];
  const out = [];
  if (/^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(t)) out.push(t.replace(/,/g, ''));
  if (/^-?\d*,\d+$/.test(t)) out.push(t.replace(',', '.'));
  return out;
}
// The SAT's rule for a fraction whose decimal doesn't fit the answer box: truncate or round it,
// but fill the box (5 characters, not counting a minus sign). For 2/3 that is .6666, .6667,
// 0.666 or 0.667, never 0.66 or 0.67. Our box has no limit, so more digits are fine too.
function isCutDecimal(entry, value) {
  const m = entry.match(/^(-?)(\d*\.(\d+))$/);
  if (!m || m[2].length < 5 || (m[1] === '-') !== (value < 0)) return false;
  const scale = 10 ** Math.min(m[3].length, 12);
  const given = Number(m[2]) * scale, exact = Math.abs(value) * scale;
  return [Math.floor(exact + 1e-6), Math.round(exact)].some(n => Math.abs(given - n) < 1e-3);
}
// "3/4", "-1.5", ".75" -> number (NaN if not numeric)
function parseNumeric(str) {
  const t = String(str).replace(/\s+/g, '');
  const m = t.match(/^(-?\d+(?:\.\d+)?|-?\.\d+)\/(\d+(?:\.\d+)?)$/);
  if (m) return Number(m[2]) === 0 ? NaN : Number(m[1]) / Number(m[2]);
  return t === '' ? NaN : Number(t);
}

function shuffleChoices(q) {
  if (isFreeResponse(q)) return q;
  const letters = ['A', 'B', 'C', 'D'].filter(l => q.choices[l] != null);
  const vals = letters.map(l => q.choices[l]);
  for (let i = vals.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [vals[i], vals[j]] = [vals[j], vals[i]];
  }
  const correctText = q.choices[q.answer];
  const newChoices = {};
  letters.forEach((l, i) => { newChoices[l] = vals[i]; });
  const newAnswer = letters.find(l => newChoices[l] === correctText);
  // Map each original letter to its post-shuffle letter so explanations that
  // cite choices as [[A]], [[B]]… still point at the right answer.
  const letterMap = {};
  letters.forEach(orig => { letterMap[orig] = letters.find(l => newChoices[l] === q.choices[orig]); });
  return { ...q, choices: newChoices, answer: newAnswer, letterMap };
}

// Explanations cite answer choices as [[A]]…[[D]] (the letter in questions.json).
// Swap each one for the letter the student actually sees.
function explanationText(q) {
  return (q.explanation || '').replace(/\[\[([A-D])\]\]/g, (_, l) => (q.letterMap && q.letterMap[l]) || l);
}

// Why-wrong rationales are keyed by ORIGINAL letter; return them keyed by displayed letter.
function displayedRationales(q) {
  const out = {};
  Object.entries(q.rationales || {}).forEach(([orig, text]) => {
    const shown = (q.letterMap && q.letterMap[orig]) || orig;
    out[shown] = String(text).replace(/\[\[([A-D])\]\]/g, (_, l) => (q.letterMap && q.letterMap[l]) || l);
  });
  return out;
}
// Full explanation HTML: why the answer is right + why each wrong choice is wrong.
function explanationHtml(q) {
  let html = `<div class="expl-main">${renderRichText(explanationText(q))}</div>`;
  const rats = displayedRationales(q);
  const letters = ['A', 'B', 'C', 'D'].filter(l => rats[l] && l !== q.answer);
  if (letters.length) {
    html += '<ul class="expl-rationales">' + letters.map(l =>
      `<li><span class="expl-letter">${l}</span><span>${renderRichText(rats[l])}</span></li>`).join('') + '</ul>';
  }
  return html;
}
// Passage/prompt text -> HTML. Supports newlines, "| a | b |" pipe tables,
// "• " bullet lines and "Text 1"/"Text 2" headings. Input is escaped first.
function renderRichText(text) {
  const lines = String(text || '').split('\n');
  let out = '', table = [], bullets = [];
  const flushTable = () => {
    if (!table.length) return;
    const rows = table.map(l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => escapeHtml(c.trim())));
    out += '<table class="passage-table"><thead><tr>' + rows[0].map(c => `<th>${c}</th>`).join('') + '</tr></thead><tbody>' +
      rows.slice(1).filter(r => !r.every(c => /^:?-+:?$/.test(c))).map(r => '<tr>' + r.map(c => `<td>${c}</td>`).join('') + '</tr>').join('') +
      '</tbody></table>';
    table = [];
  };
  const flushBullets = () => {
    if (!bullets.length) return;
    out += '<ul class="passage-notes">' + bullets.map(b => `<li>${escapeHtml(b)}</li>`).join('') + '</ul>';
    bullets = [];
  };
  lines.forEach((line, i) => {
    const t = line.trim();
    if (/^\|.*\|$/.test(t)) { flushBullets(); table.push(t); return; }
    flushTable();
    if (/^[•\-\*]\s+/.test(t) && !/^-\s*\d/.test(t)) { bullets.push(t.replace(/^[•\-\*]\s+/, '')); return; }
    flushBullets();
    if (/^Text [12]$/.test(t)) { out += `<div class="passage-text-label">${t}</div>`; return; }
    out += escapeHtml(line) + (i < lines.length - 1 ? '<br>' : '');
  });
  flushTable(); flushBullets();
  return out.replace(/(<br>){3,}/g, '<br><br>');
}

function pickQuestions({ section, topic, difficulties, count }) {
  const seenIds = getSeenIds();
  const masteredIds = getMasteredIds();
  const pool = allQuestions.filter(q =>
    (section === 'all' || q.section === section) &&
    (topic === 'all' || q.topic === topic) &&
    (difficulties === 'all' || difficulties.has(q.difficulty))
  );
  if (pool.length === 0) return [];
  const available = pool.filter(q => !masteredIds.has(q.id));
  // Unseen questions first, then seen-but-unmastered (for review), both shuffled
  const unseen = shuffle(available.filter(q => !seenIds.has(q.id)));
  const seenUnmastered = shuffle(available.filter(q => seenIds.has(q.id)));
  return [...unseen, ...seenUnmastered].slice(0, count);
}

function startPractice() {
  if (window.Paywall && !Paywall.check('question', { proceed: () => startPractice() })) return;   // js/paywall.js: free daily limit
  const section = document.getElementById('practice-section').value;
  const topic = document.getElementById('practice-topic').value;
  const difficulties = getSelectedDifficulties();
  const count = Number(document.getElementById('practice-count').value);

  const masteredIds = getMasteredIds();
  const basePool = allQuestions.filter(q =>
    (section === 'all' || q.section === section) &&
    (topic === 'all' || q.topic === topic) &&
    (difficulties === 'all' || difficulties.has(q.difficulty))
  );
  if (basePool.length === 0) {
    notify('No questions match those filters. Try widening them.');
    return;
  }
  const availableCount = basePool.filter(q => !masteredIds.has(q.id)).length;
  if (availableCount === 0) {
    askConfirm({ title: `You've mastered all ${basePool.length} questions here`, body: 'Reset your mastered questions to practice them again?', ok: 'Reset and start', cancel: 'Not now' })
      .then(ok => { if (ok) { save(KEY.mastered, []); startPractice(); } });
    return;
  }

  const qs = pickQuestions({ section, topic, difficulties, count }).map(shuffleChoices);
  addSeenIds(qs.map(q => q.id));
  currentSession = {
    mode: 'practice',
    questions: qs,
    answers: new Array(qs.length).fill(null),
    times: new Array(qs.length).fill(0),
    flagged: new Set(),
    idx: 0,
    startedAt: Date.now(),
    durationMs: null,
    _qStart: Date.now(),
  };
  go('screen-quiz');
  renderQuiz();
}

// Start an untimed practice session from an explicit list of bank questions.
// Used by weak-topic drills, the daily plan, and mistake review.
//   opts.label  -> shown in the quiz header (e.g. "Transitions drill")
//   opts.source -> tag stored on the history record (e.g. 'insights', 'plan')
function startQuestionSet(questions, opts = {}) {
  if (window.Paywall && !Paywall.check('question', { proceed: () => startQuestionSet(questions, opts) })) return null;   // js/paywall.js: free daily limit
  const qs = (questions || []).filter(Boolean).map(shuffleChoices);
  if (!qs.length) { notify('No questions available for this set yet.'); return null; }
  addSeenIds(qs.map(q => q.id));
  currentSession = {
    mode: 'practice', questions: qs,
    answers: new Array(qs.length).fill(null),
    times: new Array(qs.length).fill(0),
    flagged: new Set(), idx: 0,
    startedAt: Date.now(), durationMs: null,
    moduleLabel: opts.label || '',
    source: opts.source || null,
    _qStart: Date.now(),
  };
  go('screen-quiz');
  renderQuiz();
  return currentSession;
}

function getSelectedEndlessDifficulties() {
  const active = [...document.querySelectorAll('#endless-difficulty .diff-btn.active')];
  if (active.length === 0 || active.length === 3) return 'all';
  return new Set(active.map(b => Number(b.dataset.diff)));
}

function updateEndlessLabel() {
  const el = document.getElementById('endless-count-label');
  if (!el) return;
  const section = document.getElementById('endless-section').value;
  const topic   = document.getElementById('endless-topic').value;
  const diffs   = getSelectedEndlessDifficulties();
  const pool = allQuestions.filter(q =>
    (section === 'all' || q.section === section) &&
    (topic   === 'all' || q.topic   === topic)   &&
    (diffs   === 'all' || diffs.has(q.difficulty))
  );
  el.textContent = pool.length === 0
    ? 'No questions match these filters.'
    : `${pool.length} question${pool.length !== 1 ? 's' : ''} in pool — will cycle when exhausted`;
}

function populateEndlessTopicFilter() {
  const sel = document.getElementById('endless-topic');
  const sectionSel = document.getElementById('endless-section');
  function refresh() {
    const sec = sectionSel.value;
    const topics = new Set();
    allQuestions.forEach(q => {
      if (sec === 'all' || q.section === sec) topics.add(q.topic);
    });
    // Same skill names as the Practice topic list (was the raw slug with only its first hyphen replaced).
    sel.innerHTML = '<option value="all">All topics</option>' +
      [...topics].sort((a, b) => skillName(a).localeCompare(skillName(b))).map(t => `<option value="${escapeHtml(t)}">${escapeHtml(skillName(t))}</option>`).join('');
    updateEndlessLabel();
  }
  refresh();
}

function buildEndlessPool(config, excludeIds = new Set()) {
  const { section, topic, difficulties } = config;
  const matches = q =>
    (section === 'all' || q.section === section) &&
    (topic === 'all' || q.topic === topic) &&
    (difficulties === 'all' || difficulties.has(q.difficulty));
  let pool = allQuestions.filter(q => matches(q) && !excludeIds.has(q.id));
  if (pool.length === 0) {
    // All questions seen this cycle — reset and start a new cycle
    excludeIds.clear();
    pool = allQuestions.filter(matches);
  }
  return shuffle(pool).map(shuffleChoices);
}

function startEndless() {
  if (window.Paywall && !Paywall.check('question', { proceed: () => startEndless() })) return;   // js/paywall.js: free daily limit
  const section = document.getElementById('endless-section').value;
  const topic = document.getElementById('endless-topic').value;
  const difficulties = getSelectedEndlessDifficulties();
  const config = { section, topic, difficulties };

  const pool = buildEndlessPool(config);
  if (pool.length === 0) {
    notify('No questions match those filters. Try widening them.');
    return;
  }

  currentSession = {
    mode: 'endless',
    questions: pool,
    answers: new Array(pool.length).fill(null),
    times: new Array(pool.length).fill(0),
    flagged: new Set(),
    idx: 0,
    startedAt: Date.now(),
    durationMs: null,
    _endlessConfig: config,
    _seenIds: new Set(pool.map(q => q.id)),
    _qStart: Date.now(),
  };
  go('screen-quiz');
  renderQuiz();
}

function startTest(kind) {
  if (window.Paywall && !Paywall.check('question', { proceed: () => startTest(kind) })) return;   // js/paywall.js: free daily limit
  let section, targetCount, secPerQ;
  if (kind === 'rw') {
    section = 'rw'; targetCount = 27; secPerQ = (32 * 60) / 27;
  } else if (kind === 'math') {
    section = 'math'; targetCount = 22; secPerQ = (35 * 60) / 22;
  } else {
    section = 'all'; targetCount = 15; secPerQ = (20 * 60) / 15;
  }

  const masteredIds = getMasteredIds();
  const pool = allQuestions.filter(q => section === 'all' || q.section === section);
  const availableCount = pool.filter(q => !masteredIds.has(q.id)).length;
  if (availableCount === 0) {
    askConfirm({ title: `You've mastered all ${pool.length} questions in this section`, body: 'Reset your mastered questions to start fresh?', ok: 'Reset and start', cancel: 'Not now' })
      .then(ok => { if (ok) { save(KEY.mastered, []); startTest(kind); } });
    return;
  }

  const qs = pickQuestions({ section, topic: 'all', difficulties: 'all', count: targetCount }).map(shuffleChoices);
  addSeenIds(qs.map(q => q.id));
  const durationMs = Math.round(qs.length * secPerQ * 1000);
  currentSession = {
    mode: 'test',
    kind,
    questions: qs,
    answers: new Array(qs.length).fill(null),
    times: new Array(qs.length).fill(0),
    flagged: new Set(),
    idx: 0,
    startedAt: Date.now(),
    durationMs,
    deadline: Date.now() + durationMs,
    _qStart: Date.now(),
  };
  go('screen-quiz');
  renderQuiz();
  startTimer();
}

function startTimer() {
  if (timerHandle) clearInterval(timerHandle);
  const timerEl = document.getElementById('quiz-timer');
  const timerWrap = document.getElementById('quiz-timer-wrap');
  timerEl.hidden = false;
  delete timerEl.dataset.timerHidden;
  const toggleBtn = document.getElementById('quiz-timer-toggle');
  if (toggleBtn) { toggleBtn.classList.remove('timer-off'); toggleBtn.setAttribute('aria-pressed', 'false'); toggleBtn.setAttribute('aria-label', 'Hide timer'); }
  if (timerWrap) timerWrap.hidden = false;
  function tick() {
    const remaining = currentSession.deadline - Date.now();
    if (remaining <= 0) {
      if (!timerEl.dataset.timerHidden) timerEl.textContent = '00:00';
      finishQuiz(true);
      return;
    }
    const m = Math.floor(remaining / 60000);
    const s = Math.floor((remaining % 60000) / 1000);
    if (!timerEl.dataset.timerHidden) {
      timerEl.textContent = `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
    }
    if (remaining < 300000) timerEl.classList.add('warning');
    renderPreReviewTimer();
  }
  timerHandle = setInterval(tick, 500);
  tick();   // after setInterval, so a deadline that has already passed stops the interval too
}
// The review screen shows the same clock, unless the student hid it.
function renderPreReviewTimer() {
  const el = document.getElementById('pre-review-timer');
  const timerEl = document.getElementById('quiz-timer');
  el.hidden = !timerHandle || !!timerEl.dataset.timerHidden;
  document.getElementById('pre-review-time').textContent = timerEl.textContent;
  el.classList.toggle('warning', timerEl.classList.contains('warning'));
}
// The clock runs on the quiz and its review screen only.
on('screen:shown', id => {
  if (timerHandle && id !== 'screen-quiz' && id !== 'screen-pre-review') stopTimer();
});
function stopTimer() {
  if (timerHandle) { clearInterval(timerHandle); timerHandle = null; }
  document.getElementById('quiz-timer').hidden = true;
  document.getElementById('quiz-timer').classList.remove('warning');
  const timerWrap = document.getElementById('quiz-timer-wrap');
  if (timerWrap) timerWrap.hidden = true;
}

function renderQuiz() {
  const s = currentSession;
  s.maxIdx = Math.max(s.maxIdx ?? 0, s.idx);
  const q = s.questions[s.idx];

  // section / module label
  const labelEl = document.getElementById('quiz-section-label');
  const subEl = document.getElementById('quiz-ctx-sub');
  if (labelEl) {
    let label, sub;
    if (s.moduleLabel && s.kind === 'full') {
      const parts = s.moduleLabel.split(' · ');
      label = parts[0]; sub = parts[1] || '';
    } else if (s.moduleLabel) { label = s.moduleLabel; sub = sectionName(q.section); }
    else if (s.mode === 'test') { label = s.kind === 'rw' ? 'Reading and Writing' : s.kind === 'math' ? 'Math' : 'Mixed test'; sub = 'Timed'; }
    else if (s.mode === 'endless') { label = 'Endless'; sub = sectionName(q.section); }
    else { label = 'Practice'; sub = sectionName(q.section); }
    labelEl.textContent = label;
    if (subEl) subEl.textContent = sub;
  }

  document.getElementById('quiz-calc').hidden = q.section !== 'math';
  const refBtn = document.getElementById('quiz-ref');
  if (refBtn) refBtn.hidden = q.section !== 'math';
  if (s.mode === 'endless') {
    document.getElementById('quiz-progress').textContent = `${s.idx + 1}`;
  } else {
    document.getElementById('quiz-progress').textContent = `${s.idx + 1} of ${s.questions.length}`;
  }
  const qNumEl = document.getElementById('sat-q-num');
  if (qNumEl) qNumEl.textContent = s.idx + 1;
  const diffEl = document.getElementById('q-difficulty');
  if (diffEl) {
    const labels = { 1: 'Easy', 2: 'Medium', 3: 'Hard' };
    const keys   = { 1: 'easy', 2: 'medium', 3: 'hard' };
    diffEl.textContent = labels[q.difficulty] ?? '';
    diffEl.dataset.level = keys[q.difficulty] ?? '';
  }
  const bar = document.getElementById('quiz-progress-bar');
  if (bar) bar.style.width = s.mode === 'endless' ? '100%' : `${((s.idx + 1) / s.questions.length) * 100}%`;
  const passageEl = document.getElementById('q-passage');
  if (passageEl) {
    passageEl.hidden = !q.passage;
    passageEl.innerHTML = q.passage ? renderRichText(q.passage) : '';
    if (q.passage) renderMath(passageEl);
  }
  const promptEl = document.getElementById('q-prompt');
  promptEl.innerHTML = renderRichText(q.prompt);
  renderMath(promptEl);
  const choices = document.getElementById('q-choices');
  choices.innerHTML = '';
  if (isFreeResponse(q)) {
    renderFreeResponseInput(s, q, choices);
    renderMath(choices);
  } else {
  ['A','B','C','D'].forEach(letter => {
    if (!q.choices[letter]) return;
    const btn = document.createElement('button');
    btn.className = 'choice';
    btn.dataset.letter = letter;
    btn.innerHTML = `<span class="letter">${letter}</span><span class="ctxt">${escapeHtml(q.choices[letter])}</span>`;
    btn.setAttribute('aria-pressed', String(s.answers[s.idx] === letter));
    if (s.answers[s.idx] === letter) btn.classList.add('selected');
    // restore strikethrough state
    const struck = s._struck?.[s.idx];
    if (struck && struck.has(letter)) btn.classList.add('struck');
    btn.onclick = () => {
      // Eliminator mode: click to toggle strikethrough
      if (choices.classList.contains('elim-mode')) {
        if (btn.classList.contains('correct') || btn.classList.contains('incorrect')) return;
        s._struck = s._struck || {};
        s._struck[s.idx] = s._struck[s.idx] || new Set();
        if (s._struck[s.idx].has(letter)) {
          s._struck[s.idx].delete(letter);
          btn.classList.remove('struck');
        } else {
          s._struck[s.idx].add(letter);
          btn.classList.add('struck');
          if (s.answers[s.idx] === letter) {
            s.answers[s.idx] = null;
            btn.classList.remove('selected');
          }
        }
        updateNavigator();
        return;
      }
      if (s.mode === 'practice' && s.answers[s.idx] != null && !document.getElementById('q-explanation').hidden) return;
      s.answers[s.idx] = letter;
      [...choices.children].forEach(c => { c.classList.remove('selected'); c.setAttribute('aria-pressed', 'false'); });
      btn.classList.add('selected');
      btn.setAttribute('aria-pressed', 'true');
      updateNavigator();
    };
    btn.addEventListener('contextmenu', e => {
      e.preventDefault();
      if (btn.classList.contains('correct') || btn.classList.contains('incorrect')) return;
      s._struck = s._struck || {};
      s._struck[s.idx] = s._struck[s.idx] || new Set();
      if (s._struck[s.idx].has(letter)) {
        s._struck[s.idx].delete(letter);
        btn.classList.remove('struck');
      } else {
        s._struck[s.idx].add(letter);
        btn.classList.add('struck');
        if (s.answers[s.idx] === letter) {
          s.answers[s.idx] = null;
          btn.classList.remove('selected');
          updateNavigator();
        }
      }
    });
    choices.appendChild(btn);
  });
  renderMath(choices, { tallFractions: true });
  }

  // flag / mark for review visual
  const markBtn = document.getElementById('quiz-mark-review');
  if (markBtn) {
    // Timed tests and the full test only; it writes to s.flagged, which the test review filters on.
    markBtn.hidden = s.mode !== 'test';
    const isMarked = s.flagged.has(s.idx);
    markBtn.classList.toggle('marked', isMarked);
    markBtn.setAttribute('aria-pressed', String(isMarked));
    const markLabel = markBtn.querySelector('.mark-label');
    if (markLabel) markLabel.textContent = isMarked ? 'Marked for Review' : 'Mark for Review';
  }
  const elimBtn = document.getElementById('quiz-eliminator');
  if (elimBtn) elimBtn.hidden = s.mode !== 'test' || isFreeResponse(q);
  if (elimBtn && elimBtn.hidden) { choices.classList.remove('elim-mode'); elimBtn.classList.remove('active'); elimBtn.setAttribute('aria-pressed', 'false'); }
  const strip = document.getElementById('quiz-strip');
  if (strip) strip.hidden = s.mode !== 'test';

  // explanation reset
  const expl = document.getElementById('q-explanation');
  expl.hidden = true;

  // actions
  const submit = document.getElementById('quiz-submit');
  const skip = document.getElementById('quiz-skip');
  const next = document.getElementById('quiz-next');
  const prev = document.getElementById('quiz-prev');
  const finish = document.getElementById('quiz-finish');
  // Reset button labels (may have been changed by endless mode)
  if (s.mode !== 'endless') {
    next.textContent = 'Next';
    finish.textContent = s.mode === 'test' ? 'End Section' : 'Finish';
  }

  prev.hidden = s.idx === 0;
  if (s.mode === 'endless') {
    finish.textContent = 'End Session';
    if (s.answers[s.idx] != null && s._reviewed?.[s.idx]) {
      submit.hidden = true;
      skip.hidden = true;
      next.hidden = false;
      next.textContent = 'Next question';
      finish.hidden = false;
      showExplanation();
    } else {
      submit.hidden = false;
      skip.hidden = true;
      next.hidden = true;
      finish.hidden = false;
    }
  } else if (s.mode === 'practice') {
    if (s.answers[s.idx] != null && s._reviewed?.[s.idx]) {
      submit.hidden = true;
      skip.hidden = true;
      next.hidden = s.idx === s.questions.length - 1;
      finish.hidden = s.idx !== s.questions.length - 1;
      showExplanation();
    } else {
      submit.hidden = false;
      skip.hidden = false;
      next.hidden = true;
      finish.hidden = true;
    }
  } else {
    submit.hidden = true;
    skip.hidden = true;
    next.hidden = s.idx === s.questions.length - 1;
    finish.hidden = s.idx !== s.questions.length - 1;
    prev.hidden = s.idx === 0;
  }

  updateNavigator();
  emit('question:rendered', { session: s, question: q });
}

function showExplanation() {
  const s = currentSession;
  const q = s.questions[s.idx];
  const ans = s.answers[s.idx];
  const correct = isCorrectAnswer(q, ans);
  // mark choices: colour only, plus a word so the result never depends on colour alone
  [...document.getElementById('q-choices').children].forEach(btn => {
    const l = btn.dataset.letter;
    if (!l) return;
    btn.disabled = true;
    btn.classList.remove('selected');
    btn.removeAttribute('aria-pressed');
    btn.querySelector('.choice-tag')?.remove();
    let tag = '';
    if (l === q.answer) { btn.classList.add('correct'); tag = l === ans ? 'Your answer, correct' : 'Correct'; }
    if (l === ans && !correct) { btn.classList.add('incorrect'); tag = 'Your answer'; }
    if (tag) btn.insertAdjacentHTML('beforeend', `<em class="choice-tag">${tag}</em>`);
  });
  const expl = document.getElementById('q-explanation');
  const wasHidden = expl.hidden;
  expl.hidden = false;
  const fr = isFreeResponse(q);
  const choiceText = !fr && q.choices[q.answer] ? String(q.choices[q.answer]) : '';
  const showText = choiceText && choiceText.length <= 48 && !/[$\\]/.test(choiceText);
  const answerLine = fr
    ? `The answer is ${escapeHtml(String(q.answer))}.`
    : `The answer is ${q.answer}${showText ? `, ${escapeHtml(choiceText.replace(/[.,;:]+$/, ''))}` : ''}.`;
  const status = correct ? 'correct' : (ans != null ? 'incorrect' : 'skipped');
  const tagText = correct ? 'Correct.' : ans != null ? (fr ? `Incorrect. You entered ${escapeHtml(String(ans))}.` : `Incorrect. You picked ${ans}.`) : 'Skipped.';
  const icon = correct ? 'i-check' : 'i-x';
  const result = document.getElementById('q-result');
  result.className = 'verdict ' + status;
  result.innerHTML = `<div class="verdict-tag"><svg class="i s" aria-hidden="true"><use href="#${icon}"/></svg>${tagText}</div>
    <p class="verdict-answer">${correct && !fr ? `${q.answer}${showText ? `, ${escapeHtml(choiceText.replace(/[.,;:]+$/, ''))}` : ''}.` : answerLine}</p>`;
  const heading = document.getElementById('q-expl-h');
  if (heading) heading.textContent = fr ? 'How to get it' : `Why ${q.answer} is right`;
  const explText = document.getElementById('q-explanation-text');
  explText.innerHTML = explanationHtml(q);
  const rats = explText.querySelector('.expl-rationales');
  if (rats) rats.insertAdjacentHTML('beforebegin', '<h4>Why the others are wrong</h4>');
  renderMath(result);
  renderMath(explText);
  // Bring the verdict into view right after Submit (not when revisiting an answered question).
  if (wasHidden && s._justSubmitted) {
    s._justSubmitted = false;
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    requestAnimationFrame(() => result.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' }));
  }
}

function renderFreeResponseInput(s, q, container) {
  const wrap = document.createElement('div');
  wrap.className = 'fr-answer';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'fr-input';
  input.placeholder = 'Enter your answer';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.value = s.answers[s.idx] ?? '';
  const reviewed = s.answers[s.idx] != null && s._reviewed?.[s.idx];
  if (reviewed) {
    input.disabled = true;
    input.classList.add(isCorrectAnswer(q, s.answers[s.idx]) ? 'correct' : 'incorrect');
  } else {
    input.addEventListener('input', () => {
      s.answers[s.idx] = input.value.trim() === '' ? null : input.value;
      updateNavigator();
    });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (s.mode !== 'test') { document.getElementById('quiz-submit').click(); return; }
        const next = document.getElementById('quiz-next');
        if (!next.hidden) next.click();
      }
    });
  }
  wrap.appendChild(input);
  if (reviewed && !isCorrectAnswer(q, s.answers[s.idx])) {
    const correctLine = document.createElement('div');
    correctLine.className = 'fr-correct-line';
    correctLine.textContent = `Correct answer: ${q.answer}`;
    wrap.appendChild(correctLine);
  }
  container.appendChild(wrap);
  if (!reviewed) setTimeout(() => input.focus(), 0);
}

// The student's calendar day (not UTC: evening practice in the Americas used to count as
// tomorrow), offset by whole days.
function localDay(offset) {
  const d = new Date(); d.setDate(d.getDate() + offset);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
// A streak only counts while it is alive: last practice today or yesterday.
function currentStreak(stats) {
  return stats.lastDay === localDay(0) || stats.lastDay === localDay(-1) ? (stats.streak || 0) : 0;
}
// Adds to lifetime answered/correct totals and bumps the daily streak.
function bumpStats(count, correctCount) {
  const stats = getStats();
  stats.answered += count;
  stats.correct += correctCount;
  const today = localDay(0);
  if (stats.lastDay !== today) {
    const yesterday = localDay(-1);
    stats.streak = (stats.lastDay === yesterday) ? (stats.streak + 1) : 1;
    stats.lastDay = today;
  }
  save(KEY.stats, stats);
}

function submitAnswer() {
  const s = currentSession;
  if (s.mode === 'test') return;   // tests show answers only after the section ends
  if (s.answers[s.idx] == null) {
    const q0 = s.questions[s.idx];
    notify((isFreeResponse(q0) ? 'Enter an answer first' : 'Pick an answer first') + (s.mode === 'practice' ? ', or tap Skip.' : '.'));
    return;
  }
  recordElapsed();
  s._reviewed = s._reviewed || {};
  s._reviewed[s.idx] = true;
  const q = s.questions[s.idx];
  const correct = isCorrectAnswer(q, s.answers[s.idx]);
  if (correct) addMasteredIds([q.id]);
  bumpStats(1, correct ? 1 : 0);
  saveOpenSet(s);
  s._justSubmitted = true;
  renderQuiz();
}

function nextQuestion() {
  const s = currentSession;
  if (window.Paywall && !Paywall.checkNext(nextQuestion)) return;   // the limit shows between questions, never mid-question
  recordElapsed();
  if (s.mode === 'endless') {
    if (s.idx < s.questions.length - 1) {
      s.idx += 1;
    } else {
      // Pool exhausted — rebuild excluding already-seen questions this cycle
      const more = buildEndlessPool(s._endlessConfig, s._seenIds);
      more.forEach(q => s._seenIds.add(q.id));
      const newIdx = s.questions.length;
      s.questions.push(...more);
      s.answers.push(...new Array(more.length).fill(null));
      s.times.push(...new Array(more.length).fill(0));
      s.idx = newIdx;
    }
    renderQuiz();
    return;
  }
  if (s.idx < s.questions.length - 1) {
    s.idx += 1;
    renderQuiz();
  }
}
function prevQuestion() {
  if (currentSession.idx > 0) {
    recordElapsed();
    currentSession.idx -= 1;
    renderQuiz();
  }
}
function skipQuestion() {
  const s = currentSession;
  if (window.Paywall && s.idx < s.questions.length - 1 && !Paywall.checkNext(skipQuestion)) return;
  recordElapsed();
  if (s.idx < s.questions.length - 1) {
    s.idx += 1;
    renderQuiz();
  } else {
    finishQuiz();
  }
}
function toggleFlag() {
  const i = currentSession.idx;
  if (currentSession.flagged.has(i)) currentSession.flagged.delete(i);
  else currentSession.flagged.add(i);
  renderQuiz();
}

// One renderer for both navigators: the numbered strip under a timed test and the full grid sheet.
// States combine: a question can be current, answered and marked at once.
function navButtonHtml(s, i) {
  const isCurrent = i === s.idx;
  const isAnswered = s.answers[i] != null;
  const isFlagged = s.flagged.has(i);
  const cls = ['qb', isCurrent && 'is-current', isAnswered && 'is-answered', isFlagged && 'is-marked'].filter(Boolean).join(' ');
  const label = `Question ${i + 1}, ${isAnswered ? 'answered' : 'not answered'}${isFlagged ? ', marked for review' : ''}${isCurrent ? ', current' : ''}`;
  return `<button class="${cls}" data-qi="${i}" aria-label="${label}"${isCurrent ? ' aria-current="true"' : ''}>${i + 1}</button>`;
}
function jumpToQuestion(i) {
  if (!currentSession || i === currentSession.idx) { hideNavigator(); return; }
  recordElapsed();
  currentSession.idx = i;
  hideNavigator();
  renderQuiz();
}
function updateNavigator() {
  const s = currentSession;
  if (!s) return;
  const grid = document.getElementById('nav-grid');
  if (grid) {
    grid.innerHTML = s.questions.map((q, i) => navButtonHtml(s, i)).join('');
    grid.querySelectorAll('[data-qi]').forEach(btn => { btn.onclick = () => jumpToQuestion(Number(btn.dataset.qi)); });
  }
  const strip = document.getElementById('quiz-strip');
  if (strip && !strip.hidden) {
    strip.innerHTML = s.questions.map((q, i) => navButtonHtml(s, i)).join('');
    strip.querySelectorAll('[data-qi]').forEach(btn => { btn.onclick = () => jumpToQuestion(Number(btn.dataset.qi)); });
    const cur = strip.querySelector('[aria-current]');
    if (cur && strip.scrollWidth > strip.clientWidth) {
      const target = cur.offsetLeft - (strip.clientWidth - cur.offsetWidth) / 2;
      strip.scrollLeft = Math.max(0, target);
    }
  }
}
// Short in-app message (a toast). Used instead of alert(), which some embeds (sandboxed
// iframes) refuse, so the student would get no feedback at all.
let _notifyTimer = null;
function notify(msg, ms = 3800) {
  let el = document.getElementById('app-toast');
  if (!el) { el = document.createElement('div'); el.id = 'app-toast'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); document.body.appendChild(el); }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(_notifyTimer);
  _notifyTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// In-app confirm sheet (a native <dialog>): resolves true for the confirm button.
// The safe choice (cancel) is the primary button and has focus. With `main`, a third button is
// primary instead and resolves 'main'.
function askConfirm({ title, body = '', ok = 'OK', cancel = 'Cancel', main }) {
  return new Promise(resolve => {
    let dlg = document.getElementById('confirm-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'confirm-dialog';
      dlg.className = 'confirm-dialog';
      dlg.setAttribute('aria-labelledby', 'confirm-title');
      dlg.setAttribute('aria-describedby', 'confirm-body');
      dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close('cancel'); });
      document.body.appendChild(dlg);
    }
    dlg.innerHTML = `<form method="dialog">
      <h2 id="confirm-title"></h2><p id="confirm-body"></p>
      <div class="confirm-actions"><button class="btn" value="ok" id="confirm-ok"></button><button class="btn${main ? '' : ' primary'}" value="cancel" id="confirm-cancel"${main ? '' : ' autofocus'}></button>${main ? '<button class="btn primary" value="main" id="confirm-main" autofocus></button>' : ''}</div>
    </form>`;
    dlg.querySelector('#confirm-title').textContent = title;
    dlg.querySelector('#confirm-body').textContent = body;
    dlg.querySelector('#confirm-ok').textContent = ok;
    dlg.querySelector('#confirm-cancel').textContent = cancel;
    if (main) dlg.querySelector('#confirm-main').textContent = main;
    dlg.returnValue = '';
    dlg.onclose = () => resolve(dlg.returnValue === 'main' ? 'main' : dlg.returnValue === 'ok');
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else resolve(window.confirm(title + (body ? '\n\n' + body : '')));
  });
}

function showNavigator() {
  document.getElementById('nav-overlay').hidden = false;
  updateNavigator();
  const cur = document.querySelector('#nav-grid [aria-current]') || document.getElementById('nav-close');
  if (cur) cur.focus({ preventScroll: false });
}
function hideNavigator() {
  const ov = document.getElementById('nav-overlay');
  if (ov.hidden) return;
  ov.hidden = true;
  document.getElementById('quiz-nav-toggle')?.focus({ preventScroll: true });
}

// Full SAT practice test (startFullSat, startFullSatModule, showModuleBreak,
// showFullSatResults) lives in js/fulltest.js.

function finishQuiz(timeUp = false) {
  // If full SAT mode, show module break instead
  if (currentSession.kind === 'full' && fullSatState) {
    showModuleBreak();
    return;
  }
  stopTimer();
  recordElapsed();
  const s = currentSession;
  // For endless mode, trim to only reviewed questions
  if (s.mode === 'endless' && !keepAnswered(s)) {
    notify('Answer at least one question before ending the session.');
    return;
  }
  if (s.mode !== 'test') {
    removeKey(KEY.openSet);
    forgetRecovered(s.startedAt);
  }
  s.durationMs = Date.now() - s.startedAt;
  let correct = 0;
  s.questions.forEach((q, i) => { if (isCorrectAnswer(q, s.answers[i])) correct += 1; });
  addSeenIds(s.questions.map(q => q.id));
  if (s.mode === 'test') {
    const correctIds = s.questions.filter((q, i) => isCorrectAnswer(q, s.answers[i])).map(q => q.id);
    addMasteredIds(correctIds);
    // Test mode has no per-question Submit step, so lifetime stats are
    // only recorded here, once, for the whole section.
    bumpStats(s.questions.length, correct);
  }
  const sessionTs = Date.now();
  const hist = getHistory();
  hist.unshift({ when: sessionTs, mode: s.mode, kind: s.kind || null, source: s.source || null, score: correct, total: s.questions.length, durationMs: s.durationMs });
  save(KEY.history, hist.slice(0, 50));
  const modeLabel = s.mode === 'test' ? `Test_${s.kind || 'mixed'}` : s.mode === 'endless' ? 'Endless' : 'Practice';
  const rows = appendQuestionLog(sessionTs, new Date(sessionTs).toISOString(), modeLabel, s.questions, s.answers, s.times, s.durationMs);
  emit('session:finished', { session: s, record: hist[0], rows });
  showResults(timeUp);
}

function showResults(timeUp) {
  const s = currentSession;
  let correct = 0;
  s.questions.forEach((q, i) => { if (isCorrectAnswer(q, s.answers[i])) correct += 1; });
  const pct = Math.round(correct / s.questions.length * 100);
  document.getElementById('result-score').textContent = `${correct} / ${s.questions.length}`;
  document.getElementById('result-pct').textContent = pct + '%';
  const summary = document.getElementById('results-summary');
  if (summary) {
    summary.classList.remove('good', 'okay', 'low');
    summary.classList.add(pct >= 80 ? 'good' : pct >= 60 ? 'okay' : 'low');
  }
  const resultBar = document.getElementById('result-bar');
  if (resultBar) setTimeout(() => { resultBar.style.width = pct + '%'; }, 100);

  const timeEl = document.getElementById('result-time');
  if (s.mode === 'test' || s.mode === 'endless') {
    const min = Math.floor(s.durationMs / 60000);
    const sec = Math.floor((s.durationMs % 60000) / 1000);
    timeEl.hidden = false;
    timeEl.textContent = s.mode === 'endless'
      ? `Session time: ${min}m ${sec}s`
      : `Time: ${min}m ${sec}s${timeUp ? ' (time expired)' : ''}`;
  } else {
    timeEl.hidden = true;
  }

  // breakdown by section/topic
  const buckets = {};
  s.questions.forEach((q, i) => {
    const key = q.section;
    if (!buckets[key]) buckets[key] = { correct: 0, total: 0 };
    buckets[key].total += 1;
    if (isCorrectAnswer(q, s.answers[i])) buckets[key].correct += 1;
  });
  const bd = document.getElementById('result-breakdown');
  bd.innerHTML = Object.entries(buckets).map(([k, v]) => `
    <div class="breakdown-item">
      <strong>${v.correct}/${v.total}</strong>
      ${k === 'math' ? 'Math' : 'Reading & Writing'}
    </div>
  `).join('');

  // review
  const review = document.getElementById('review-list');
  review.innerHTML = s.questions.map((q, i) => {
    const ans = s.answers[i];
    const correctChoice = q.answer;
    const correct = isCorrectAnswer(q, ans);
    const cls = ans == null ? 'unanswered' : (correct ? 'correct' : 'incorrect');
    const status = ans == null ? 'Skipped' : (correct ? 'Correct' : `Your answer: ${escapeHtml(String(ans))}`);
    const correctDisplay = isFreeResponse(q) ? escapeHtml(String(correctChoice)) : `${correctChoice} (${escapeHtml(q.choices[correctChoice] || '')})`;
    return `
      <div class="review-item ${cls}">
        ${q.passage ? `<details class="review-passage"><summary>Show passage</summary>${renderRichText(q.passage)}</details>` : ''}
        <div class="review-q">${i + 1}. ${renderRichText(q.prompt)}</div>
        <div class="review-meta"><span class="review-skill">${escapeHtml(skillName(q.topic))}</span> · <strong>${status}</strong> · Correct: ${correctDisplay}</div>
        <div class="review-expl">${explanationHtml(q)}</div>
      </div>
    `;
  }).join('');
  renderMath(review);
  // Back from Results goes to where the session was started, not into the finished quiz
  // (where Finish could save the same session twice).
  while (screenStack.length > 1 && ['screen-quiz', 'screen-pre-review', 'screen-module-break'].includes(screenStack[screenStack.length - 1])) screenStack.pop();
  go('screen-results');
  emit('results:shown', { session: s });
}

// The clock keeps running here, and the section is submitted when it reaches zero.
function showPreSubmitReview() {
  const s = currentSession;
  renderPreReviewTimer();
  const answered = s.answers.filter(a => a != null).length;
  const unanswered = s.questions.length - answered;
  const flagged = [...s.flagged].length;
  document.getElementById('pre-review-summary').innerHTML = `
    <div class="pre-review-stat"><span class="pre-review-num">${answered}</span><small>Answered</small></div>
    <div class="pre-review-stat${unanswered > 0 ? ' pre-review-warn' : ''}"><span class="pre-review-num">${unanswered}</span><small>Unanswered</small></div>
    <div class="pre-review-stat${flagged > 0 ? ' pre-review-flag' : ''}"><span class="pre-review-num">${flagged}</span><small>Marked for Review</small></div>
  `;
  const grid = document.getElementById('pre-review-grid');
  grid.innerHTML = s.questions.map((q, i) => {
    const isAnswered = s.answers[i] != null;
    const isFlagged = s.flagged.has(i);
    const cls = ['qb', isAnswered && 'is-answered', isFlagged && 'is-marked'].filter(Boolean).join(' ');
    return `<button class="${cls}" data-qidx="${i}" aria-label="Question ${i + 1}, ${isAnswered ? 'answered' : 'not answered'}${isFlagged ? ', marked for review' : ''}">${i+1}</button>`;
  }).join('');
  grid.querySelectorAll('[data-qidx]').forEach(btn => {
    btn.onclick = () => {
      recordElapsed();
      currentSession.idx = Number(btn.dataset.qidx);
      screenStack.pop();
      go('screen-quiz', false);
      renderQuiz();
    };
  });
  go('screen-pre-review');
}

// ---------- search ----------
let _searchResults = [];
let _searchSection = 'all';
let _searchDebounce = null;

function openSearch() {
  document.getElementById('search-overlay').hidden = false;
  setTimeout(() => document.getElementById('search-input').focus(), 80);
}
function closeSearch() {
  document.getElementById('search-overlay').hidden = true;
  document.getElementById('search-input').value = '';
  document.getElementById('search-clear').hidden = true;
  document.getElementById('search-results').innerHTML =
    '<p class="search-hint muted small">Search across all questions by keyword, topic, or phrase.</p>';
  document.getElementById('search-actions').hidden = true;
  _searchResults = [];
}

function runSearch() {
  const raw = document.getElementById('search-input').value;
  const query = raw.trim().toLowerCase();
  document.getElementById('search-clear').hidden = !raw;
  const container = document.getElementById('search-results');
  const actionsEl = document.getElementById('search-actions');

  if (!query) {
    container.innerHTML = '<p class="search-hint muted small">Search across all questions by keyword, topic, or phrase.</p>';
    actionsEl.hidden = true;
    _searchResults = [];
    return;
  }

  const words = query.split(/\s+/).filter(Boolean);
  _searchResults = allQuestions.filter(q => {
    if (_searchSection !== 'all' && q.section !== _searchSection) return false;
    const hay = [q.prompt, q.topic, explanationText(q), q.answer || '', ...(q.choices ? Object.values(q.choices) : [])].join(' ').toLowerCase();
    return words.every(w => hay.includes(w));
  });

  if (_searchResults.length === 0) {
    container.innerHTML = '<p class="search-empty muted">No questions match your search.</p>';
    actionsEl.hidden = true;
    return;
  }

  const shown = _searchResults.slice(0, 60);
  container.innerHTML = shown.map(q => {
    const sec = q.section === 'math' ? 'Math' : 'R&amp;W';
    const diff = q.difficulty === 1 ? 'Easy' : q.difficulty === 2 ? 'Medium' : 'Hard';
    const prompt = escapeHtml(q.prompt.length > 150 ? q.prompt.slice(0, 150) + '…' : q.prompt);
    return `<div class="sr-item">
      <div class="sr-tags">
        <span class="sr-badge sr-${q.section}">${sec}</span>
        <span class="sr-badge">${escapeHtml(q.topic.replace(/-/g,' '))}</span>
        <span class="sr-badge sr-d${q.difficulty}">${diff}</span>
      </div>
      <div class="sr-prompt">${prompt}</div>
    </div>`;
  }).join('');

  if (_searchResults.length > 60) {
    container.insertAdjacentHTML('beforeend',
      `<p class="muted small" style="padding:10px 16px 4px">Showing 60 of ${_searchResults.length} matches.</p>`);
  }

  const practiceN = Math.min(_searchResults.length, 50);
  document.getElementById('search-practice-btn').textContent =
    `Practice ${practiceN} question${practiceN !== 1 ? 's' : ''}`;
  actionsEl.hidden = false;
}

function startSearchPractice() {
  if (_searchResults.length === 0) return;
  const qs = shuffle(_searchResults).slice(0, 50).map(shuffleChoices);
  currentSession = {
    mode: 'practice', questions: qs,
    answers: new Array(qs.length).fill(null),
    times: new Array(qs.length).fill(0),
    flagged: new Set(), idx: 0,
    startedAt: Date.now(), durationMs: null,
    _qStart: Date.now(),
  };
  addSeenIds(qs.map(q => q.id));
  closeSearch();
  go('screen-quiz');
  renderQuiz();
}

// ---------- export ----------
function exportSessionCSV() {
  const s = currentSession;
  if (!s || !s.questions || s.questions.length === 0) {
    notify('No session to export yet. Finish a practice set or test first.');
    return;
  }
  const totalMs = s.durationMs ?? (s.times || []).reduce((a, b) => a + b, 0);
  const rows = [
    ['Q', 'Section', 'Topic', 'Difficulty', 'Prompt', 'Correct_Answer', 'Your_Answer', 'Result', 'Time_Seconds'],
    ...s.questions.map((q, i) => {
      const ans = s.answers[i] || '';
      const result = !ans ? 'Skipped' : isCorrectAnswer(q, ans) ? 'Correct' : 'Incorrect';
      const timeSec = Math.round(((s.times && s.times[i]) || 0) / 1000);
      return [i + 1, q.section, q.topic, q.difficulty,
        String(q.prompt || '').replace(/"/g, '""'), q.answer, ans, result, timeSec];
    }),
    [],
    ['Overall Time (seconds)', Math.round(totalMs / 1000)],
    ['Overall Time', fmtDuration(totalMs)],
  ];
  const csv = rows.map(r => r.map(v => `"${v}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: 'sat-session-results.csv' });
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function exportHistoryCSV() {
  const log = getQuestionLog();
  if (log.length === 0) {
    notify('Nothing to export yet. Finish a session first.');
    return;
  }
  const header = ['Session_ID', 'DateTime', 'Mode', 'Question_ID', 'Section', 'Skill', 'Difficulty',
    'Prompt', 'Choice_A', 'Choice_B', 'Choice_C', 'Choice_D', 'Correct_Answer', 'Your_Answer', 'Result',
    'Time_Seconds', 'Session_Total_Time_Seconds'];
  const rows = [header, ...log.map(r => {
    const q = questionById.get(r.id) || {};
    return [r.sid, new Date(r.t).toISOString(), r.mode, r.id, r.section, skillName(r.topic), r.difficulty,
      q.prompt || '', q.choices?.A || '', q.choices?.B || '', q.choices?.C || '', q.choices?.D || '',
      q.answer ?? '', r.given, r.result, r.sec, r.total];
  })];
  const csv = rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: 'sat-full-history.csv' });
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

// tallFractions: draw fractions full size instead of the small inline form (answer choices).
function renderMath(el, { tallFractions = false } = {}) {
  if (!el || typeof renderMathInElement !== 'function') return;
  try {
    renderMathInElement(el, {
      delimiters: [
        { left: '$$', right: '$$', display: true },
        { left: '\\[', right: '\\]', display: true },
        { left: '$',  right: '$',  display: false },
        { left: '\\(', right: '\\)', display: false },
      ],
      throwOnError: false,
      preProcess: tex => (tallFractions && tex.includes('\\frac') ? '\\displaystyle ' + tex : tex),
      ignoredTags: ['script','noscript','style','textarea','pre','code'],
    });
  } catch {}
}

// ---------- home stats ----------
// Correct-answer rate over the last 7 days, and the change from the 7 days before.
function weeklyAccuracy(now = Date.now()) {
  const WEEK = 7 * 86400000;
  const rows = getQuestionLog().filter(r => r.result === 'Correct' || r.result === 'Incorrect');
  const tally = (from, to) => {
    let n = 0, c = 0;
    rows.forEach(r => { if (r.t >= from && r.t < to) { n += 1; if (r.result === 'Correct') c += 1; } });
    return { n, pct: n ? Math.round(c / n * 100) : null };
  };
  return { week: tally(now - WEEK, now + 1), prev: tally(now - 2 * WEEK, now - WEEK) };
}
function refreshHome() {
  const stats = getStats();
  const scoreboard = computeScoreboard();
  const streak = currentStreak(stats);
  document.getElementById('streak-num').textContent = streak;
  const unit = document.getElementById('streak-unit');
  if (unit) unit.textContent = streak === 1 ? 'day' : 'days';
  document.getElementById('stat-questions').textContent = scoreboard.answered;
  const hour = new Date().getHours();
  const greet = document.getElementById('home-greeting');
  if (greet) greet.textContent = hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const sub = document.getElementById('home-sub');
  if (sub) sub.textContent = 'Practice for the SAT® exam';
  const accEl = document.getElementById('stat-accuracy');
  const accLabel = document.getElementById('stat-acc-label');
  const deltaEl = document.getElementById('stat-acc-delta');
  const wk = weeklyAccuracy();
  if (wk.week.n) {
    accLabel.textContent = 'Correct this week';
    accEl.textContent = wk.week.pct + '%';
    const d = wk.prev.n >= 5 ? wk.week.pct - wk.prev.pct : null;
    deltaEl.textContent = d == null ? `${wk.week.n} answered` : d === 0 ? 'Same as last week' : `${d > 0 ? '+' : '−'}${Math.abs(d)} pts on last week`;
    deltaEl.classList.toggle('up', d != null && d > 0);
  } else {
    accLabel.textContent = 'Correct overall';
    accEl.textContent = scoreboard.accuracy != null ? scoreboard.accuracy + '%' : '—';
    deltaEl.textContent = scoreboard.answered ? 'Nothing this week yet' : 'No answers yet';
    deltaEl.classList.remove('up');
  }

  // reminder banner
  const settings = getSettings();
  const hours = settings.reminderHours;
  const banner = document.getElementById('reminder-banner');
  if (hours > 0) {
    const last = load(KEY.lastOpen, 0);
    const elapsed = Date.now() - last;
    if (elapsed > hours * 3600 * 1000) {
      banner.hidden = false;
      const days = currentStreak(stats);
      document.getElementById('reminder-text').textContent =
        days > 0 ? `Keep your ${days}-day streak going: a short set counts.` : 'A few questions today keeps the plan on track.';
    } else {
      banner.hidden = true;
    }
  } else {
    banner.hidden = true;
  }
  save(KEY.lastOpen, Date.now());
  emit('home:refresh');
}

// ---------- history ----------
function renderHistory() {
  const masteredIds = getMasteredIds();
  const total = allQuestions.length;
  const masteredCount = [...masteredIds].filter(id => questionById.has(id)).length;
  const remaining = total - masteredCount;
  const seenInfo = document.getElementById('seen-count-info');
  if (seenInfo) {
    seenInfo.textContent = `${masteredCount} of ${total} questions mastered · ${remaining} remaining`;
  }

  const scoreboard = computeScoreboard();
  const scoreQEl = document.getElementById('scoreboard-questions');
  const scoreAEl = document.getElementById('scoreboard-accuracy');
  if (scoreQEl) scoreQEl.textContent = scoreboard.answered;
  if (scoreAEl) scoreAEl.textContent = scoreboard.accuracy != null ? scoreboard.accuracy + '%' : '—';

  const list = document.getElementById('history-list');
  const hist = getHistory();
  if (hist.length === 0) {
    list.innerHTML = '<div class="history-empty">No sessions yet. Finish a practice set and it shows up here.</div>';
    return;
  }
  list.innerHTML = hist.map(h => {
    const d = new Date(h.when);
    const date = d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const mode = h.mode === 'test' ? `Test (${h.kind})` : h.mode === 'endless' ? 'Endless' : 'Practice';
    const pct = Math.round(h.score / h.total * 100);
    return `<div class="history-item">
      <div>
        <strong>${h.score} / ${h.total}</strong> <span class="history-item-meta">· ${pct}% · ${mode}</span>
        <div class="history-item-meta">${date}</div>
      </div>
      <button class="icon-btn delete-history-btn" data-when="${h.when}" title="Delete this session" aria-label="Delete this session"><svg class="i" aria-hidden="true"><use href="#i-trash"/></svg></button>
    </div>`;
  }).join('');

  list.querySelectorAll('.delete-history-btn').forEach(btn => {
    btn.onclick = () => {
      askConfirm({ title: 'Delete this session?', body: 'It is removed from your history and stats. This can\'t be undone.', ok: 'Delete', cancel: 'Keep it' })
        .then(ok => { if (ok) deleteHistorySession(Number(btn.dataset.when)); });
    };
  });
}

// Removes one session from history along with its logged questions, and
// demotes any seen/mastered question IDs that are no longer backed by
// another remaining session, then refreshes every view that depends on it.
function deleteHistorySession(when) {
  const hist = getHistory();
  const newHist = hist.filter(h => h.when !== when);
  if (newHist.length === hist.length) return;
  save(KEY.history, newHist);

  const log = getQuestionLog();
  const removedRows = log.filter(row => row.sid === when);
  if (removedRows.length) {
    const remainingLog = log.filter(row => row.sid !== when);
    save(KEY.questionLog, remainingLog);

    const seen = getSeenIds();
    const mastered = getMasteredIds();
    const touchedIds = new Set(removedRows.map(row => row.id));
    touchedIds.forEach(id => {
      const stillLogged = remainingLog.some(row => row.id === id);
      const stillCorrect = remainingLog.some(row => row.id === id && row.result === 'Correct');
      if (!stillLogged) seen.delete(id);
      if (!stillCorrect) mastered.delete(id);
    });
    save(KEY.seen, [...seen]);
    save(KEY.mastered, [...mastered]);
  }

  renderHistory();
  refreshHome();
}

// ---------- settings ----------
function darkenHex(hex, factor) {
  const r = parseInt(hex.slice(1,3), 16);
  const g = parseInt(hex.slice(3,5), 16);
  const b = parseInt(hex.slice(5,7), 16);
  return '#' + [r,g,b].map(c => Math.round(c * factor).toString(16).padStart(2,'0')).join('');
}

function hexRgb(hex) { return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)); }
function rgbHex(rgb) { return '#' + rgb.map(c => Math.round(Math.max(0, Math.min(255, c))).toString(16).padStart(2, '0')).join(''); }
function mixHex(a, b, t) { const x = hexRgb(a), y = hexRgb(b); return rgbHex(x.map((c, i) => c + (y[i] - c) * t)); }
function relLum(hex) {
  return hexRgb(hex).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); })
    .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0);
}
function contrastRatio(a, b) { const la = relLum(a), lb = relLum(b); return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05); }

// A custom accent fills buttons and the selected answer as picked. Where it is used as text it is
// nudged toward the page's ink until it reaches 4.5:1 on a card, and button text flips between
// white and night indigo, whichever reads better on it. Re-run when the theme changes.
function applyAccentColor(hex) {
  const root = document.documentElement;
  const props = ['--accent', '--accent-dark', '--accent-ink', '--on-accent', '--focus'];
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) { props.forEach(p => root.style.removeProperty(p)); return; }
  const dark = root.dataset.theme === 'dark';
  const surface = dark ? '#182046' : '#ffffff';
  let ink = hex;
  for (let i = 0; i < 12 && contrastRatio(ink, surface) < 4.5; i++) ink = mixHex(ink, dark ? '#ffffff' : '#141a3a', 0.15);
  const on = contrastRatio('#ffffff', hex) >= contrastRatio('#141a3a', hex) ? '#ffffff' : '#141a3a';
  root.style.setProperty('--accent', hex);
  root.style.setProperty('--accent-ink', ink);
  root.style.setProperty('--on-accent', on);
  root.style.setProperty('--accent-dark', mixHex(hex, dark ? '#ffffff' : '#000000', 0.22));
  root.style.setProperty('--focus', `0 0 0 3px ${dark ? '#0e1330' : '#ffffff'}, 0 0 0 5px ${ink}`);
}

// 'system' follows the device's light/dark setting, live.
const _darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
function resolveTheme(theme) { return theme === 'system' ? (_darkQuery && _darkQuery.matches ? 'dark' : 'light') : theme; }
if (_darkQuery && _darkQuery.addEventListener) {
  _darkQuery.addEventListener('change', () => { if (getSettings().theme !== 'system') return;
    applyTheme('system');
    const dark = document.documentElement.dataset.theme === 'dark';
    const moon = document.getElementById('calc-icon-moon'), sun = document.getElementById('calc-icon-sun');
    if (moon && sun) { moon.hidden = dark; sun.hidden = !dark; }
  });
}
function applyTheme(setting) {
  const theme = resolveTheme(setting);
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === 'dark' ? '#0e1330' : '#f1f3f8';
  applyAccentColor(getSettings().accentColor || '');
}

function applySettings() {
  const s = getSettings();
  applyTheme(s.theme);
  document.getElementById('theme-select').value = s.theme;
  document.getElementById('reminder-interval').value = String(s.reminderHours);
  document.getElementById('accent-color').value = s.accentColor || DEFAULT_ACCENT[resolveTheme(s.theme)] || DEFAULT_ACCENT.light;
}

// ---------- import ----------
function addImportedQuestions(newQs) {
  const existing = load(KEY.imported, []);
  save(KEY.imported, [...existing, ...newQs]);
  allQuestions = [...allQuestions, ...newQs];
  populateTopicFilter();
  populateEndlessTopicFilter();
}

function parseImportText(text) {
  const blocks = text.split(/\n---+\n?/).filter(b => b.trim());
  const results = [];
  const errors = [];
  blocks.forEach((block, idx) => {
    const q = { choices: {} };
    block.trim().split('\n').forEach(line => {
      const m = line.match(/^([A-Za-z]+):\s*(.*)/);
      if (!m) return;
      const key = m[1].toUpperCase();
      const val = m[2].trim();
      if (key === 'Q') q.prompt = val;
      else if (key === 'A') q.choices.A = val;
      else if (key === 'B') q.choices.B = val;
      else if (key === 'C') q.choices.C = val;
      else if (key === 'D') q.choices.D = val;
      else if (key === 'ANSWER') q.answer = val.toUpperCase().charAt(0);
      else if (key === 'SECTION') q.section = val.toLowerCase().includes('math') ? 'math' : 'rw';
      else if (key === 'TOPIC') q.topic = val.toLowerCase();
      else if (key === 'DIFFICULTY') q.difficulty = Math.min(3, Math.max(1, parseInt(val) || 2));
      else if (key === 'EXPLAIN' || key === 'EXPLANATION') q.explanation = val;
    });
    if (q.prompt && q.choices.A && q.choices.B && ['A','B','C','D'].includes(q.answer)) {
      q.section = q.section || 'math';
      q.topic = q.topic || 'general';
      q.difficulty = q.difficulty || 2;
      q.explanation = q.explanation || '';
      q.id = `imported-${Date.now()}-${idx}`;
      results.push(q);
    } else {
      errors.push(idx + 1);
    }
  });
  return { results, errors };
}

function deleteQuestion(id) {
  // Remove from imported list if it's a custom question
  const imported = load(KEY.imported, []);
  const newImported = imported.filter(q => q.id !== id);
  save(KEY.imported, newImported);

  // Track deleted built-in question IDs
  const deleted = load(KEY.deleted, []);
  if (!deleted.includes(id)) {
    save(KEY.deleted, [...deleted, id]);
  }

  allQuestions = allQuestions.filter(q => q.id !== id);
  populateTopicFilter();
  populateEndlessTopicFilter();
  renderManageList();
}

function renderManageList() {
  const search = (document.getElementById('manage-search')?.value || '').toLowerCase();
  const section = document.getElementById('manage-section-filter')?.value || 'all';
  const list = document.getElementById('manage-question-list');
  const countEl = document.getElementById('manage-count');
  if (!list) return;

  let display = allQuestions.filter(q =>
    (section === 'all' || q.section === section) &&
    (!search || q.prompt.toLowerCase().includes(search) || (q.topic || '').toLowerCase().includes(search))
  );

  countEl.textContent = `Showing ${display.length} of ${allQuestions.length} questions`;

  if (display.length === 0) {
    list.innerHTML = '<p class="muted">No questions match.</p>';
    return;
  }

  list.innerHTML = display.map(q => {
    const isImported = q.id.startsWith('imported-');
    const tag = isImported ? '<span class="manage-tag imported-tag">Custom</span>' : '';
    const diff = ['', 'Easy', 'Medium', 'Hard'][q.difficulty] || '';
    return `<div class="manage-question-card" data-id="${escapeHtml(q.id)}">
      <div class="manage-question-meta">${tag}<span class="manage-tag">${(q.section || '').toUpperCase()}</span><span class="manage-tag">${escapeHtml(q.topic || '')}</span><span class="manage-tag">${diff}</span></div>
      <p class="manage-question-prompt">${escapeHtml(q.prompt)}</p>
      <button class="btn danger small delete-q-btn" data-id="${escapeHtml(q.id)}">Delete</button>
    </div>`;
  }).join('');

  list.querySelectorAll('.delete-q-btn').forEach(btn => {
    btn.onclick = () => {
      askConfirm({ title: 'Delete this question?', body: 'This can\'t be undone.', ok: 'Delete', cancel: 'Keep it' })
        .then(ok => { if (ok) deleteQuestion(btn.dataset.id); });
    };
  });
}

function initImportScreen() {
  // tab switching
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const tab = btn.dataset.tab;
      document.getElementById('import-paste-panel').hidden = tab !== 'paste';
      document.getElementById('import-manual-panel').hidden = tab !== 'manual';
      document.getElementById('import-manage-panel').hidden = tab !== 'manage';
      if (tab === 'manage') renderManageList();
    };
  });

  document.getElementById('manage-search').addEventListener('input', renderManageList);
  document.getElementById('manage-section-filter').addEventListener('change', renderManageList);

  // parse button
  let parsedQuestions = [];
  document.getElementById('import-parse-btn').onclick = () => {
    const text = document.getElementById('import-text').value;
    const { results, errors } = parseImportText(text);
    parsedQuestions = results;
    const preview = document.getElementById('import-preview');
    const confirmBtn = document.getElementById('import-confirm-btn');
    if (results.length === 0) {
      preview.hidden = false;
      preview.innerHTML = '<div class="preview-item preview-error">No valid questions found. Check the format above.</div>';
      confirmBtn.hidden = true;
      return;
    }
    preview.hidden = false;
    preview.innerHTML = results.map((q, i) => `
      <div class="preview-item">
        <strong>${i + 1}.</strong> ${escapeHtml(q.prompt)}
        <div class="preview-meta">${q.section.toUpperCase()} · ${escapeHtml(q.topic)} · Difficulty ${q.difficulty} · Answer: ${q.answer}</div>
      </div>
    `).join('') + (errors.length ? `<div class="preview-item preview-error">Skipped blocks (missing required fields): ${errors.join(', ')}</div>` : '');
    confirmBtn.hidden = false;
    confirmBtn.textContent = `Add ${results.length} Question${results.length !== 1 ? 's' : ''}`;
  };

  // confirm button
  document.getElementById('import-confirm-btn').onclick = () => {
    if (parsedQuestions.length === 0) return;
    addImportedQuestions(parsedQuestions);
    document.getElementById('import-text').value = '';
    document.getElementById('import-preview').hidden = true;
    document.getElementById('import-confirm-btn').hidden = true;
    parsedQuestions = [];
    notify(`Added. Your bank now has ${allQuestions.length} questions.`);
  };

  // manual add
  document.getElementById('mq-add-btn').onclick = () => {
    const prompt = document.getElementById('mq-prompt').value.trim();
    const a = document.getElementById('mq-a').value.trim();
    const b = document.getElementById('mq-b').value.trim();
    const answer = document.getElementById('mq-answer').value;
    if (!prompt || !a || !b) {
      document.getElementById('mq-status').textContent = 'Prompt, Choice A, and Choice B are required.';
      return;
    }
    const c = document.getElementById('mq-c').value.trim();
    const d = document.getElementById('mq-d').value.trim();
    const q = {
      id: `imported-${Date.now()}`,
      prompt,
      choices: { A: a, B: b },
      answer,
      section: document.getElementById('mq-section').value,
      topic: document.getElementById('mq-topic').value.trim().toLowerCase() || 'general',
      difficulty: Number(document.getElementById('mq-difficulty').value),
      explanation: document.getElementById('mq-explain').value.trim(),
    };
    if (c) q.choices.C = c;
    if (d) q.choices.D = d;
    addImportedQuestions([q]);
    ['mq-prompt','mq-a','mq-b','mq-c','mq-d','mq-topic','mq-explain'].forEach(id => {
      document.getElementById(id).value = '';
    });
    document.getElementById('mq-status').textContent = `Saved! Bank has ${allQuestions.length} questions total.`;
  };
}

// ---------- cheatsheets ----------
// The list, the loader and the sheet header live in js/cheatsheets.js; each sheet is an HTML
// fragment in www/cheatsheets/ (format: docs/CHEATSHEETS.md).

// ---------- notifications / reminders ----------
async function enableNotifications() {
  if (!('Notification' in window)) {
    document.getElementById('notif-status').textContent = 'Notifications not supported on this device.';
    return;
  }
  const perm = await Notification.requestPermission();
  document.getElementById('notif-status').textContent = `Permission: ${perm}`;
  if (perm === 'granted') {
    new Notification(APP_NAME, { body: 'Reminders are on. One set a day keeps your streak going.' });
    scheduleReminder();
  }
}
function scheduleReminder() {
  const s = getSettings();
  if (s.reminderHours <= 0) return;
  if (Notification.permission !== 'granted') return;
  const last = load(KEY.lastOpen, Date.now());
  const next = last + s.reminderHours * 3600 * 1000;
  const wait = next - Date.now();
  if (wait <= 0) {
    new Notification(APP_NAME, { body: 'Time for today\'s SAT practice.' });
    save(KEY.lastOpen, Date.now());
  } else {
    setTimeout(() => {
      if (document.hidden) {
        new Notification(APP_NAME, { body: 'Time for today\'s SAT practice.' });
      }
      scheduleReminder();
    }, Math.min(wait, 6 * 3600 * 1000));
  }
}

// ---------- service worker / PWA ----------
// The service worker serves the cached copy first, so after a deploy the new version takes
// control in the background. Reload into it as soon as that's harmless: right away on Home,
// otherwise the next time the student comes back to Home (never mid-question).
try {
  // Reading navigator.serviceWorker throws in an opaque-origin sandboxed frame.
  if ('serviceWorker' in navigator) {
    const sw = navigator.serviceWorker;
    const hadController = !!sw.controller;   // false on the very first visit: nothing to replace
    let reloading = false;
    const reloadIntoUpdate = () => { if (!reloading) { reloading = true; location.reload(); } };
    const onHome = () => { const cur = document.querySelector('.screen:not([hidden])'); return !cur || cur.id === 'screen-home'; };
    sw.addEventListener('controllerchange', () => {
      if (!hadController) return;
      if (onHome()) reloadIntoUpdate();
      else on('screen:shown', id => { if (id === 'screen-home') reloadIntoUpdate(); });
    });
    window.addEventListener('load', () => { sw.register('sw.js').catch(() => {}); });
    // An installed app can stay open for days: look for a new version whenever it comes back.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) sw.getRegistration().then(r => r && r.update()).catch(() => {});
    });
  }
} catch (e) { /* no offline cache here */ }
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  document.getElementById('install-prompt').hidden = false;
});
document.getElementById('install-btn').onclick = async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  document.getElementById('install-prompt').hidden = true;
};

// ---------- wire up ----------
document.addEventListener('DOMContentLoaded', async () => {
  applySettings();
  recoverOpenSet();
  refreshHome();

  // back button
  document.getElementById('back-btn').onclick = back;
  document.getElementById('settings-btn').onclick = () => go('screen-settings');

  // navigation tiles
  document.querySelectorAll('[data-go]').forEach(el => {
    el.addEventListener('click', () => {
      const target = el.dataset.go;
      if (target === 'screen-cheatsheets') renderCheatsheets();
      if (target === 'screen-history') renderHistory();
      go(target);
    });
  });

  initImportScreen();

  document.getElementById('reminder-dismiss').onclick = () => {
    document.getElementById('reminder-banner').hidden = true;
    save(KEY.lastOpen, Date.now());
  };

  // practice
  document.querySelectorAll('#practice-difficulty .diff-btn').forEach(btn => {
    btn.addEventListener('click', () => { btn.classList.toggle('active'); updateUnseenLabel(); });
  });
  document.getElementById('practice-topic').addEventListener('change', updateUnseenLabel);
  document.getElementById('practice-start').onclick = startPractice;

  // endless mode
  document.querySelectorAll('#endless-difficulty .diff-btn').forEach(btn => {
    btn.addEventListener('click', () => { btn.classList.toggle('active'); updateEndlessLabel(); });
  });
  document.getElementById('endless-section').addEventListener('change', () => {
    populateEndlessTopicFilter();
  });
  document.getElementById('endless-topic').addEventListener('change', updateEndlessLabel);
  document.getElementById('endless-start').onclick = startEndless;

  // test
  document.querySelectorAll('[data-test]').forEach(b => {
    b.onclick = () => {
      if (b.dataset.test === 'full') startFullSat();
      else startTest(b.dataset.test);
    };
  });

  // quiz controls
  document.getElementById('quiz-submit').onclick = submitAnswer;
  document.getElementById('quiz-skip').onclick = skipQuestion;
  document.getElementById('quiz-next').onclick = nextQuestion;
  document.getElementById('quiz-prev').onclick = prevQuestion;

  // calculator panel
  const calcPanel = document.getElementById('calc-panel');
  const calcBackdrop = document.getElementById('calc-backdrop');
  function openCalc() {
    const frame = document.getElementById('calc-frame');
    if (frame && !frame.getAttribute('src') && frame.dataset.src) frame.src = frame.dataset.src;
    calcPanel.setAttribute('aria-hidden', 'false');
    calcBackdrop.hidden = false;
    document.body.classList.add('calc-open');
  }
  function closeCalc() {
    calcPanel.setAttribute('aria-hidden', 'true');
    calcBackdrop.hidden = true;
    document.body.classList.remove('calc-open');
  }
  document.getElementById('quiz-calc').onclick = openCalc;
  document.getElementById('calc-close').onclick = closeCalc;
  calcBackdrop.addEventListener('click', closeCalc);

  // report button: in-app report sheet (js/account.js)
  document.getElementById('quiz-report').onclick = () => {
    const q = currentSession?.questions[currentSession?.idx];
    if (typeof openReportSheet === 'function') openReportSheet(q);
  };

  // theme toggle inside calc panel
  const moonIcon = document.getElementById('calc-icon-moon');
  const sunIcon  = document.getElementById('calc-icon-sun');
  function syncCalcThemeIcon() {
    const isDark = document.documentElement.dataset.theme === 'dark';
    moonIcon.hidden = isDark;
    sunIcon.hidden  = !isDark;
  }
  syncCalcThemeIcon();
  document.getElementById('calc-theme-toggle').onclick = () => {
    const s = getSettings();
    s.theme = resolveTheme(s.theme) === 'dark' ? 'light' : 'dark';
    save(KEY.settings, s);
    applyTheme(s.theme);
    document.getElementById('theme-select').value = s.theme;
    syncCalcThemeIcon();
  };
  document.getElementById('quiz-finish').onclick = () => {
    if (currentSession.mode === 'test') {
      showPreSubmitReview();
    } else if (currentSession.mode === 'endless') {
      askConfirm({ title: 'End this session?', body: 'You\'ll see your results, and the answers are saved to History.', ok: 'End session', cancel: 'Keep going' })
        .then(ok => { if (ok) finishQuiz(); });
    } else {
      finishQuiz();
    }
  };

  // Quiz exit (← back button in SAT header)
  document.getElementById('quiz-exit-btn')?.addEventListener('click', async () => {
    if (currentSession?.mode === 'test') {
      const ok = await askConfirm({ title: 'Leave this test?', body: 'Timed sections aren\'t saved, so your answers so far will be lost.', ok: 'Leave test', cancel: 'Keep going' });
      if (!ok) return;
    } else if (currentSession?.mode === 'endless') {
      const ok = await askConfirm({ title: 'Leave this session?', body: 'To save your answers, use End Session instead.', ok: 'Leave without saving', cancel: 'Keep going' });
      if (!ok) return;
    }
    stopTimer();
    recordElapsed();
    if (currentSession?.mode === 'practice' && keepAnswered(currentSession)) { finishQuiz(); return; }   // saves what was answered
    removeKey(KEY.openSet);
    back();
  });

  // Timer show/hide toggle
  document.getElementById('quiz-timer-toggle')?.addEventListener('click', function() {
    const timer = document.getElementById('quiz-timer');
    if (timer.dataset.timerHidden) {
      delete timer.dataset.timerHidden;
      this.classList.remove('timer-off');
      this.setAttribute('aria-pressed', 'false');
      this.setAttribute('aria-label', 'Hide timer');
      if (currentSession?.deadline) {
        const left = Math.max(0, currentSession.deadline - Date.now());
        timer.textContent = `${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`;
      }
    } else {
      timer.dataset.timerHidden = '1';
      timer.textContent = 'Show';
      this.classList.add('timer-off');
      this.setAttribute('aria-pressed', 'true');
      this.setAttribute('aria-label', 'Show timer');
    }
  });

  // ABC Eliminator toggle
  document.getElementById('quiz-eliminator')?.addEventListener('click', function() {
    const choicesEl = document.getElementById('q-choices');
    const active = choicesEl.classList.toggle('elim-mode');
    this.classList.toggle('active', active);
    this.setAttribute('aria-pressed', String(active));
  });

  // Navigator
  document.getElementById('quiz-nav-toggle').onclick = showNavigator;
  document.getElementById('nav-close').onclick = hideNavigator;
  document.getElementById('nav-overlay').addEventListener('click', e => {
    if (e.target === document.getElementById('nav-overlay')) hideNavigator();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !document.getElementById('nav-overlay').hidden) hideNavigator();
  });

  // Mark for Review button
  document.getElementById('quiz-mark-review').onclick = toggleFlag;

  // Reference sheet
  const refPanel = document.getElementById('ref-panel');
  const refBackdrop = document.getElementById('ref-backdrop');
  document.getElementById('quiz-ref').onclick = () => { refPanel.hidden = false; refBackdrop.hidden = false; };
  document.getElementById('ref-close').onclick = () => { refPanel.hidden = true; refBackdrop.hidden = true; };
  refBackdrop.addEventListener('click', () => { refPanel.hidden = true; refBackdrop.hidden = true; });

  // Pre-submit review
  document.getElementById('pre-review-back').onclick = () => {
    screenStack.pop();
    go('screen-quiz', false);
    renderQuiz();
  };
  document.getElementById('pre-review-submit').onclick = () => finishQuiz();

  // Full SAT module break
  document.getElementById('break-quit').onclick = () => {
    if (fullSatState) showFullSatResults(); else finishQuiz();
  };

  // Export history CSV
  document.getElementById('export-csv').onclick = exportHistoryCSV;

  // Export session CSV (on results screen)
  document.getElementById('export-session-csv').onclick = exportSessionCSV;

  // Search
  document.getElementById('search-btn').onclick = openSearch;
  document.getElementById('search-close').onclick = closeSearch;
  document.getElementById('search-clear').onclick = () => {
    document.getElementById('search-input').value = '';
    document.getElementById('search-clear').hidden = true;
    runSearch();
    document.getElementById('search-input').focus();
  };
  document.getElementById('search-input').addEventListener('input', () => {
    clearTimeout(_searchDebounce);
    _searchDebounce = setTimeout(runSearch, 220);
  });
  document.getElementById('search-input').addEventListener('keydown', e => {
    if (e.key === 'Escape') closeSearch();
  });
  document.getElementById('search-practice-btn').onclick = startSearchPractice;
  document.querySelectorAll('.sf-btn').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.sf-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      _searchSection = btn.dataset.sf;
      runSearch();
    };
  });

  // settings
  document.getElementById('theme-select').onchange = (e) => {
    const s = getSettings(); s.theme = e.target.value; save(KEY.settings, s);
    applyTheme(s.theme);
    if (!s.accentColor) document.getElementById('accent-color').value = DEFAULT_ACCENT[resolveTheme(s.theme)];
  };
  document.getElementById('accent-color').oninput = (e) => {
    const s = getSettings(); s.accentColor = e.target.value; save(KEY.settings, s);
    applyAccentColor(e.target.value);
  };
  document.getElementById('accent-reset').onclick = () => {
    const s = getSettings(); s.accentColor = ''; save(KEY.settings, s);
    applyAccentColor('');
    document.getElementById('accent-color').value = DEFAULT_ACCENT[resolveTheme(s.theme)] || DEFAULT_ACCENT.light;
  };
  document.getElementById('reminder-interval').onchange = (e) => {
    const s = getSettings(); s.reminderHours = Number(e.target.value); save(KEY.settings, s);
  };
  document.getElementById('enable-notifs').onclick = enableNotifications;
  document.getElementById('reset-app').onclick = async () => {
    if (!await askConfirm({ title: 'Reset all data?', body: 'This erases your stats, history, plan and settings on this device and logs you out.', ok: 'Erase everything', cancel: 'Cancel' })) return;
    Object.values(KEY).forEach(k => removeKey(k));
    // Last, because removing a key above records it as a deletion. Those records would delete the
    // account's copy at the next login.
    removeKey(KEY.syncStamps);
    removeKey(KEY.syncMeta);
    location.reload();
  };
  document.getElementById('clear-history').onclick = async () => {
    if (!await askConfirm({ title: 'Clear history?', body: 'This clears your history and mastered questions, so you\'ll see every question again.', ok: 'Clear history', cancel: 'Cancel' })) return;
    save(KEY.history, []);
    save(KEY.seen, []);
    save(KEY.mastered, []);
    save(KEY.questionLog, []);
    save(KEY.stats, { answered: 0, correct: 0, streak: 0, lastDay: null });
    renderHistory();
    refreshHome();
  };
  document.getElementById('reset-seen').onclick = async () => {
    if (!await askConfirm({ title: 'Reset mastered questions?', body: 'Every question becomes available again.', ok: 'Reset', cancel: 'Cancel' })) return;
    save(KEY.mastered, []);
    renderHistory();
  };

  try {
    await loadQuestions();
    updateUnseenLabel();
  } catch (e) {
    notify('Could not load the questions. Check your connection and reload.', 15000);
    console.error('[load] questions', e);
  }

  if ('Notification' in window) {
    document.getElementById('notif-status').textContent = `Permission: ${Notification.permission}`;
    if (Notification.permission === 'granted') scheduleReminder();
  }
});
