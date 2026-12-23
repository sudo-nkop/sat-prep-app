// v2 feature module: insights (see docs/V2_ARCHITECTURE.md)
// Weak-topic report: per-skill stats from the question log, a small-sample-safe
// weakness ranking, pace warnings, 10-question drills, and three views
// (home card, results block, "Your Weak Spots" screen).
//
// Public globals (other modules may call these):
//   getSkillStats()            -> [{topic, name, section, domain, attempts, correct, missRate, avgSec, recentMissRate, ...}]
//   getWeakSkills(n = 3)       -> the n weakest skills with enough data, weakest first
//   buildSkillDrill(topic, n)  -> up to n bank questions picked for a drill in that skill
//   startSkillDrill(topic)     -> launches a 10-question drill
'use strict';

(function () {
  const MIN_ATTEMPTS = 5;        // a skill needs this many answers before it can be called weak
  const UNLOCK_ANSWERS = 20;     // answers needed before the report unlocks
  const PRIOR_STRENGTH = 5;      // Bayesian shrinkage: pseudo-answers at the student's overall miss rate
  const RECENT_WINDOW = 20;
  const DRILL_SIZE = 10;
  const PACE = { rw: 71, math: 95 };   // Digital SAT seconds per question
  const MAX_SEC = 600;                  // ignore idle time beyond 10 min on one question

  // v1 bank slugs -> v2 domain, used only to group old data on the Weak Spots screen.
  const LEGACY_DOMAIN = {
    punctuation: 'conventions', grammar: 'conventions', verbs: 'conventions', pronouns: 'conventions',
    apostrophes: 'conventions', 'parallel-structure': 'conventions', 'sentence-structure': 'conventions',
    conjunctions: 'expression-ideas', synthesis: 'expression-ideas', rhetoric: 'expression-ideas', concision: 'expression-ideas',
    inference: 'information-ideas', 'main-idea': 'information-ideas', 'central-idea': 'information-ideas',
    evidence: 'information-ideas', quantitative: 'information-ideas',
    'vocabulary-in-context': 'craft-structure', 'two-text': 'craft-structure', 'craft-structure': 'craft-structure',
    algebra: 'algebra', inequalities: 'algebra', lines: 'algebra', 'linear-models': 'algebra',
    'advanced-math': 'advanced-math', functions: 'advanced-math', quadratics: 'advanced-math', exponential: 'advanced-math',
    exponents: 'advanced-math', radicals: 'advanced-math', rational: 'advanced-math', polynomials: 'advanced-math',
    sequences: 'advanced-math',
    statistics: 'psda', 'data-analysis': 'psda', percents: 'psda', probability: 'psda', ratios: 'psda', rates: 'psda',
    geometry: 'geometry-trig', trigonometry: 'geometry-trig',
  };

  // ---------- helpers ----------
  const esc = s => escapeHtml(String(s == null ? '' : s));
  const pct = x => Math.round(x * 100);
  function displayName(topic) {
    const n = skillName(topic);
    return n ? n.charAt(0).toUpperCase() + n.slice(1) : 'Unknown skill';
  }
  function fmtSec(sec) {
    sec = Math.round(sec);
    if (sec < 60) return sec + 's';
    const m = Math.floor(sec / 60), s = sec % 60;
    return s ? `${m}m ${s}s` : `${m}m`;
  }
  function skillMeta(topic, fallbackSection) {
    const sk = skillTaxonomy.skills[topic];
    if (sk) {
      const d = skillTaxonomy.domains[sk.domain];
      return { section: (d && d.section) || fallbackSection || 'rw', domain: sk.domain, known: true };
    }
    return { section: fallbackSection || 'rw', domain: LEGACY_DOMAIN[topic] || null, known: false };
  }
  const isTestMode = mode => /^test/i.test(String(mode || ''));
  // A row counts as an attempt if answered. Skips count as misses only in timed
  // tests (the SAT scores them wrong); a practice set abandoned midway is ignored.
  function rowOutcome(r) {
    if (r.result === 'Correct') return 1;
    if (r.result === 'Incorrect') return 0;
    if (r.result === 'Skipped' && isTestMode(r.mode)) return 0;
    return null;
  }

  // topic -> [questions], rebuilt when the bank loads (O(n))
  let byTopic = new Map();
  function indexBank() {
    byTopic = new Map();
    for (const q of allQuestions) {
      if (!q || !q.topic) continue;
      if (!byTopic.has(q.topic)) byTopic.set(q.topic, []);
      byTopic.get(q.topic).push(q);
    }
  }
  function bankFor(topic) {
    if (!byTopic.size && allQuestions.length) indexBank();
    return byTopic.get(topic) || [];
  }

  // ---------- stats ----------
  // One pass over the log. Returns { skills: Map(topic -> acc), total, sectionMiss }.
  function aggregate(log) {
    const skills = new Map();
    const sec = { rw: { n: 0, miss: 0 }, math: { n: 0, miss: 0 } };
    let total = 0;
    for (const r of log) {
      if (!r || !r.topic) continue;
      const out = rowOutcome(r);
      if (out == null) continue;
      let a = skills.get(r.topic);
      if (!a) {
        a = { topic: r.topic, rowSection: r.section, outcomes: [], secSum: 0, secN: 0, testSecSum: 0, testSecN: 0,
              diffSum: 0, diffN: 0, lastT: 0, byId: new Map() };
        skills.set(r.topic, a);
      }
      a.outcomes.push(out);
      const s = Number(r.sec);
      if (s > 0) {
        const c = Math.min(s, MAX_SEC);
        a.secSum += c; a.secN += 1;
        if (isTestMode(r.mode)) { a.testSecSum += c; a.testSecN += 1; }
      }
      const d = Number(r.difficulty);
      if (d >= 1 && d <= 3) { a.diffSum += d + (out ? 0.5 : -0.5); a.diffN += 1; }
      a.lastT = Math.max(a.lastT, Number(r.t) || 0);
      a.byId.set(r.id, out);           // latest outcome per question
      const bucket = sec[r.section === 'math' ? 'math' : 'rw'];
      bucket.n += 1; bucket.miss += out ? 0 : 1;
      total += 1;
    }
    const overall = (sec.rw.miss + sec.math.miss) / Math.max(1, total);
    const sectionMiss = {
      rw: sec.rw.n >= 10 ? sec.rw.miss / sec.rw.n : (total ? overall : 0.35),
      math: sec.math.n >= 10 ? sec.math.miss / sec.math.n : (total ? overall : 0.35),
    };
    return { skills, total, sectionMiss };
  }

  function summarize(a, sectionMiss) {
    const meta = skillMeta(a.topic, a.rowSection);
    const n = a.outcomes.length;
    const correct = a.outcomes.reduce((x, y) => x + y, 0);
    const missRate = n ? 1 - correct / n : null;
    const recent = a.outcomes.slice(-RECENT_WINDOW);
    const recentCorrect = recent.reduce((x, y) => x + y, 0);
    const recentMissRate = recent.length ? 1 - recentCorrect / recent.length : null;
    // trend: newer half (max 20) vs. everything before it
    let trend = null, earlierMissRate = null;
    if (n >= 10) {
      const w = Math.min(RECENT_WINDOW, Math.floor(n / 2));
      const newer = a.outcomes.slice(-w), older = a.outcomes.slice(0, n - w);
      const newerMiss = 1 - newer.reduce((x, y) => x + y, 0) / newer.length;
      earlierMissRate = 1 - older.reduce((x, y) => x + y, 0) / older.length;
      const delta = newerMiss - earlierMissRate;
      trend = delta <= -0.1 ? 'improving' : delta >= 0.1 ? 'slipping' : 'steady';
    }
    // Bayesian shrinkage toward the student's own section miss rate, so 2/3 wrong
    // does not outrank 12/20 wrong. Blend lifetime and recent so practice counts.
    const prior = sectionMiss[meta.section] ?? 0.35;
    const shrink = (miss, cnt) => (miss + PRIOR_STRENGTH * prior) / (cnt + PRIOR_STRENGTH);
    const weakness = n
      ? 0.5 * shrink(n - correct, n) + 0.5 * shrink(recent.length - recentCorrect, recent.length)
      : prior;
    const avgSec = a.secN ? a.secSum / a.secN : null;
    // Pace check prefers timed-test answers (practice time includes reading explanations).
    const paceSec = a.testSecN >= 3 ? a.testSecSum / a.testSecN : avgSec;
    const pace = PACE[meta.section] || PACE.rw;
    return {
      topic: a.topic,
      name: displayName(a.topic),
      section: meta.section,
      domain: meta.domain,
      attempts: n,
      correct,
      missRate,
      avgSec,
      recentMissRate,
      // extras
      earlierMissRate,
      trend,
      weakness,
      level: a.diffN ? a.diffSum / a.diffN : null,   // ~ difficulty the student handles (1–3 scale)
      paceSec,
      overPaceSec: paceSec != null ? paceSec - pace : null,
      timedAttempts: a.testSecN >= 3 ? a.testSecN : a.secN,
      lastSeen: a.lastT || null,
      _byId: a.byId,
    };
  }

  function computeAll() {
    const agg = aggregate(getQuestionLog());
    const list = [...agg.skills.values()].map(a => summarize(a, agg.sectionMiss));
    list.sort((x, y) => y.weakness - x.weakness || y.attempts - x.attempts);
    return { list, total: agg.total, sectionMiss: agg.sectionMiss };
  }

  const publicShape = s => {
    const { _byId, ...rest } = s;
    return rest;
  };

  // All skills with at least one answer, weakest first.
  function getSkillStats() {
    return computeAll().list.map(publicShape);
  }
  // The n weakest skills with enough answers to judge (>= MIN_ATTEMPTS and at least one miss).
  function getWeakSkills(n = 3) {
    return computeAll().list
      .filter(s => s.attempts >= MIN_ATTEMPTS && s.missRate > 0)
      .slice(0, n)
      .map(publicShape);
  }
  function weakFrom(list, n) {
    return list.filter(s => s.attempts >= MIN_ATTEMPTS && s.missRate > 0).slice(0, n);
  }
  function slowFrom(list, n) {
    return list
      .filter(s => s.timedAttempts >= MIN_ATTEMPTS && s.overPaceSec != null &&
        s.overPaceSec >= 20 && s.paceSec >= (PACE[s.section] || 71) * 1.25)
      .sort((a, b) => b.overPaceSec - a.overPaceSec)
      .slice(0, n);
  }

  // ---------- drill picker ----------
  // Missed-before first, then unseen, then seen-not-mastered, then mastered (only to fill).
  // Within a group, questions closest to slightly above the student's level come first.
  function buildSkillDrill(topic, n = DRILL_SIZE, stat) {
    const pool = bankFor(topic);
    if (!pool.length) return [];
    if (!stat) stat = computeAll().list.find(s => s.topic === topic) || null;
    const byId = stat ? stat._byId : new Map();
    const level = stat && stat.level != null ? stat.level : 1.5;
    const target = Math.max(1, Math.min(3, level + 0.5));
    const mastered = getMasteredIds();
    const seen = getSeenIds();
    const groups = [[], [], [], []];
    for (const q of pool) {
      const last = byId.get(q.id);
      let g;
      if (last === 0) g = 0;   // latest attempt was a miss, even if it was right once before
      else if (last == null && !seen.has(q.id) && !mastered.has(q.id)) g = 1;
      else if (!mastered.has(q.id) && last !== 1) g = 2;
      else g = 3;
      groups[g].push({ q, k: Math.abs((Number(q.difficulty) || 2) - target) + Math.random() * 0.6 });
    }
    const out = [];
    for (const g of groups) {
      g.sort((a, b) => a.k - b.k);
      for (const { q } of g) { if (out.length >= n) break; out.push(q); }
      if (out.length >= n) break;
    }
    return shuffle(out);
  }
  function startSkillDrill(topic, force) {
    // js/paywall.js: with the paywall on, a free plan drills only its weakest skills
    if (!force && window.Paywall && !Paywall.check('skill', { topic, skillName: displayName(topic), proceed: () => startSkillDrill(topic, true) })) return null;
    const qs = buildSkillDrill(topic, DRILL_SIZE);
    if (!qs.length) { notify('No questions for this skill in the bank yet.'); return null; }
    return startQuestionSet(qs, { label: `${displayName(topic)} drill`, source: 'insights' });
  }

  // ---------- rendering bits ----------
  function tone(acc) { return acc >= 0.8 ? 'good' : acc >= 0.6 ? 'ok' : 'bad'; }
  function bar(acc, extra = '') {
    if (acc == null) return `<div class="ins-bar ins-bar-empty ${extra}"><span style="width:0"></span></div>`;
    return `<div class="ins-bar ${extra}" role="img" aria-label="${pct(acc)}% correct"><span class="ins-${tone(acc)}" style="width:${Math.max(2, pct(acc))}%"></span></div>`;
  }
  function trendHtml(t) {
    if (t === 'improving') return '<span class="ins-trend ins-good" title="Improving: you miss fewer of these lately">↗ Improving</span>';
    if (t === 'slipping') return '<span class="ins-trend ins-bad" title="Slipping: you miss more of these lately">↘ Slipping</span>';
    if (t === 'steady') return '<span class="ins-trend ins-flat" title="Steady">→ Steady</span>';
    return '';
  }
  function drillBtn(topic, cls = 'btn small', text) {
    const count = Math.min(DRILL_SIZE, bankFor(topic).length);
    if (!count) return '';
    return `<button class="${cls}" data-ins-drill="${esc(topic)}">${esc(text || `Practice ${count}`)}</button>`;
  }
  function headline(s) {
    const count = Math.min(DRILL_SIZE, bankFor(s.topic).length);
    return `You miss <strong>${pct(s.missRate)}%</strong> of ${esc(s.name)} questions.` +
      (count ? ` Practice these ${count}.` : '');
  }
  function weakCard(s, opts = {}) {
    const acc = 1 - s.missRate;
    const recentNote = s.trend === 'improving' ? ' · getting better'
      : s.trend === 'slipping' ? ' · worse lately' : '';
    return `
      <div class="ins-weak ${opts.compact ? 'ins-weak-compact' : ''}">
        <div class="ins-weak-main">
          <p class="ins-headline">${headline(s)}</p>
          ${bar(acc)}
          <p class="ins-sub">${s.correct}/${s.attempts} correct · ${esc(sectionName(s.section))}${s.avgSec ? ' · ' + fmtSec(s.avgSec) + ' avg' : ''}${recentNote}</p>
        </div>
        ${drillBtn(s.topic, 'btn primary ins-drill-btn', `Practice ${Math.min(DRILL_SIZE, bankFor(s.topic).length)}`)}
      </div>`;
  }
  function paceLine(s) {
    return `<li><span>You spend <strong>${fmtSec(s.paceSec)}</strong> on ${esc(s.name)} questions, about ${fmtSec(s.overPaceSec)} over pace.</span>
      ${drillBtn(s.topic, 'btn small')}</li>`;
  }
  // ---------- paywall (js/paywall.js): skills past the free ones ----------
  const lockIcon = '<svg class="pw-lock" aria-hidden="true"><use href="#i-lock"/></svg>';
  function lockState() {
    const free = window.Paywall && Paywall.active() ? Paywall.freeSkills() : null;
    return { free, locked: t => !!free && !free.has(t) };
  }
  function unlockBtn(topic) {
    return `<button type="button" class="pw-unlock" data-ins-drill="${esc(topic)}" aria-label="Unlock ${esc(displayName(topic))} with the pass">${lockIcon}Unlock with the pass</button>`;
  }
  function lockedRows(list, ls, shown, max = 3) {
    if (!ls.free) return '';
    const ranked = weakFrom(list, 99).filter(s => ls.locked(s.topic));
    if (!ranked.length) return '';
    const rows = ranked.slice(0, max).map((s, i) => `
      <li class="pw-locked-row"><span class="pw-rank">${shown + i + 1}</span><span class="pw-name">${esc(s.name)}</span>${unlockBtn(s.topic)}</li>`).join('');
    const more = ranked.length - max;
    return `<ul class="pw-locked-list" aria-label="More weak skills, in the full report">${rows}</ul>
      ${more > 0 ? `<p class="pw-more">${more} more weak skill${more > 1 ? 's' : ''} in the full report.</p>` : ''}`;
  }

  function unlockHtml(total) {
    const left = Math.max(0, UNLOCK_ANSWERS - total);
    return `
      <div class="ins-locked">
        <div class="ins-lock-icon" aria-hidden="true"><svg class="i"><use href="#i-target"/></svg></div>
        <div class="ins-lock-body">
          <p class="ins-headline">Answer ${UNLOCK_ANSWERS} questions to unlock your weak-topic report</p>
          <div class="ins-bar"><span class="ins-accent" style="width:${pct(Math.min(1, total / UNLOCK_ANSWERS))}%"></span></div>
          <p class="ins-sub">${total} of ${UNLOCK_ANSWERS} answered · ${left} to go</p>
        </div>
      </div>`;
  }

  // ---------- home card ----------
  function renderHome() {
    const el = document.getElementById('home-insights-card');
    if (!el) return;
    const { list, total } = computeAll();
    let body;
    if (total < UNLOCK_ANSWERS) {
      body = unlockHtml(total);
    } else {
      const top = weakFrom(list, 1)[0];
      if (!top) {
        body = `<p class="ins-headline">No weak spots yet. Keep practicing so each skill gets ${MIN_ATTEMPTS}+ answers.</p>`;
      } else if (top.missRate < 0.15) {
        body = `<p class="ins-headline">Your lowest skill is ${esc(top.name)} at <strong>${pct(1 - top.missRate)}%</strong>. Nice work. A quick drill keeps it sharp.</p>
          <div class="ins-actions">${drillBtn(top.topic, 'btn primary ins-drill-btn', `Practice ${Math.min(DRILL_SIZE, bankFor(top.topic).length)}`)}</div>`;
      } else {
        const count = Math.min(DRILL_SIZE, bankFor(top.topic).length);
        const missPct = pct(top.missRate);
        body = `
          <h3 class="ins-home-title">You miss ${missPct}% of ${esc(top.name)} questions.</h3>
          <div class="meter ins-meter" role="img" aria-label="${missPct}% missed"><i style="width:${Math.max(2, missPct)}%"></i></div>
          <div class="ins-home-foot">
            <p class="ins-sub">${top.attempts - top.correct} wrong in your ${top.attempts} answers${top.trend === 'improving' ? ', getting better' : top.trend === 'slipping' ? ', worse lately' : ''}</p>
            ${count ? drillBtn(top.topic, 'btn primary ins-drill-btn', `Practice these ${count}`) : ''}
          </div>`;
      }
    }
    const ls = lockState();
    const lockedCount = ls.free ? weakFrom(list, 99).filter(s => ls.locked(s.topic)).length : 0;
    const lockLine = lockedCount
      ? `<p class="pw-more ins-home-locked">${lockIcon} ${lockedCount} more weak skill${lockedCount > 1 ? 's' : ''} in the full report · <button type="button" class="pw-unlock" data-pw-open="info">Unlock with the pass</button></p>` : '';
    el.innerHTML = `
      <div class="ins-card ins-home">
        <div class="ins-card-head">
          <span class="ins-eyebrow">Weakest skill</span>
          ${total >= UNLOCK_ANSWERS ? '<button class="ins-link" data-ins-open>All skills</button>' : ''}
        </div>
        ${body}
        ${lockLine}
      </div>`;
  }

  // ---------- results block ----------
  let lastRows = null;
  function rowsFromSession(session) {
    if (!session || !Array.isArray(session.questions)) return [];
    const mode = session.mode === 'test' ? 'Test' : session.mode;
    return session.questions.map((q, i) => {
      const a = session.answers ? session.answers[i] : null;
      return { topic: q.topic, section: q.section, mode,
        result: a == null ? 'Skipped' : isCorrectAnswer(q, a) ? 'Correct' : 'Incorrect',
        sec: Math.round(((session.times && session.times[i]) || 0) / 1000) };
    });
  }
  function renderResults(rows) {
    const el = document.getElementById('results-insights');
    if (!el) return;
    if (!rows || !rows.length) { el.innerHTML = ''; return; }
    const by = new Map();
    for (const r of rows) {
      const out = rowOutcome(r);
      if (out == null || !r.topic) continue;
      const b = by.get(r.topic) || { topic: r.topic, section: r.section, n: 0, c: 0 };
      b.n += 1; b.c += out;
      by.set(r.topic, b);
    }
    const skills = [...by.values()].sort((a, b) => (a.c / a.n) - (b.c / b.n) || b.n - a.n);
    const { list, total } = computeAll();
    const weak = weakFrom(list, 2);
    const MAX_ROWS = 8;
    const rowsHtml = skills.slice(0, MAX_ROWS).map(b => `
      <li class="ins-row">
        <div class="ins-row-name">${esc(displayName(b.topic))}</div>
        ${bar(b.c / b.n, 'ins-bar-sm')}
        <div class="ins-row-score ins-${tone(b.c / b.n)}">${b.c}/${b.n}</div>
      </li>`).join('');
    const rest = skills.slice(MAX_ROWS);
    const restMin = rest.length ? Math.min(...rest.map(b => b.c / b.n)) : 1;
    const more = rest.length
      ? `<p class="ins-sub">+ ${rest.length} more skill${rest.length > 1 ? 's' : ''}${restMin >= 1 ? ', all perfect' : `, all at ${pct(restMin)}% or better`}.</p>` : '';
    let lifetime;
    if (total < UNLOCK_ANSWERS) lifetime = unlockHtml(total);
    else if (weak.length) lifetime = weak.map(s => weakCard(s, { compact: true })).join('');
    else lifetime = '<p class="ins-sub">No skill has enough misses to flag yet. Keep going.</p>';
    el.innerHTML = `
      <div class="ins-card ins-results">
        ${skills.length ? `
          <div class="ins-card-head"><span class="ins-eyebrow">This session by skill</span><span class="ins-sub">worst first</span></div>
          <ul class="ins-rows">${rowsHtml}</ul>${more}` : ''}
        <div class="ins-card-head ins-gap"><span class="ins-eyebrow">Your weakest topics overall</span>
          ${total >= UNLOCK_ANSWERS ? '<button class="ins-link" data-ins-open>All skills</button>' : ''}</div>
        ${lifetime}
      </div>`;
  }

  // ---------- Weak Spots screen ----------
  function renderScreen() {
    const el = document.getElementById('screen-insights');
    if (!el) return;
    const { list, total } = computeAll();
    const stats = new Map(list.map(s => [s.topic, s]));
    // Every skill that has bank questions or answers.
    const topics = new Set([...byTopic.keys(), ...stats.keys()]);
    const tree = { rw: new Map(), math: new Map() };   // section -> domain -> [topic]
    const sectionOf = new Map();
    for (const q of allQuestions) if (q && q.topic && !sectionOf.has(q.topic)) sectionOf.set(q.topic, q.section);
    for (const t of topics) {
      const st = stats.get(t);
      const meta = skillMeta(t, st ? st.section : sectionOf.get(t));
      const sec = meta.section === 'math' ? 'math' : 'rw';
      const dom = meta.domain || '_other';
      if (!tree[sec].has(dom)) tree[sec].set(dom, []);
      tree[sec].get(dom).push(t);
    }
    const domainOrder = Object.keys(skillTaxonomy.domains || {});
    const skillOrder = Object.keys(skillTaxonomy.skills || {});
    const ord = (arr, x) => { const i = arr.indexOf(x); return i < 0 ? 1e9 : i; };

    const weak = weakFrom(list, 3).filter(s => s.missRate >= 0.2);
    const slow = slowFrom(list, 3);
    const answeredSkills = list.length;
    const overallAcc = total ? list.reduce((x, s) => x + s.correct, 0) / total : null;

    const ls = lockState();
    const focus = total < UNLOCK_ANSWERS
      ? unlockHtml(total)
      : (weak.length
        ? weak.map(s => weakCard(s)).join('')
        : '<p class="ins-sub">No skill below 80% with enough answers. Strong work. Use the list below to keep every skill fresh.</p>') +
        lockedRows(list, ls, ls.free ? ls.free.size : 0);

    const skillRow = t => {
      const s = stats.get(t);
      const name = s ? s.name : displayName(t);
      if (ls.locked(t)) {
        return `<li class="ins-skill is-locked">
          <div class="ins-skill-top"><span class="ins-skill-name">${esc(name)}</span><span class="ins-skill-pct">${lockIcon}</span></div>
          ${bar(null)}
          <div class="ins-skill-meta"><span>${s ? s.attempts + ' answered' : 'Not tried yet'}</span>${unlockBtn(t)}</div>
        </li>`;
      }
      if (!s) {
        return `<li class="ins-skill ins-skill-new">
          <div class="ins-skill-top"><span class="ins-skill-name">${esc(name)}</span><span class="ins-skill-pct ins-muted">—</span></div>
          ${bar(null)}
          <div class="ins-skill-meta"><span>Not tried yet</span>${drillBtn(t, 'btn small', `Try ${Math.min(DRILL_SIZE, bankFor(t).length)}`)}</div>
        </li>`;
      }
      const acc = 1 - s.missRate;
      const thin = s.attempts < MIN_ATTEMPTS;
      const pace = PACE[s.section] || 71;
      const slowFlag = s.paceSec != null && s.timedAttempts >= MIN_ATTEMPTS && s.overPaceSec >= 20 && s.paceSec >= pace * 1.25;
      return `<li class="ins-skill">
        <div class="ins-skill-top"><span class="ins-skill-name">${esc(name)}</span>
          <span class="ins-skill-pct ins-${thin ? 'muted' : tone(acc)}">${pct(acc)}%</span></div>
        ${bar(acc, thin ? 'ins-bar-thin' : '')}
        <div class="ins-skill-meta">
          <span>${s.attempts} answered${thin ? ' · need ' + (MIN_ATTEMPTS - s.attempts) + ' more' : ''}</span>
          ${s.avgSec ? `<span class="${slowFlag ? 'ins-bad' : ''}" title="${slowFlag ? 'Over pace (' + pace + 's per question)' : 'Average time per question'}"><svg class="i s" aria-hidden="true" style="vertical-align:-3px;margin-right:3px"><use href="#i-clock"/></svg>${fmtSec(s.avgSec)}</span>` : ''}
          ${trendHtml(s.trend)}
          ${drillBtn(t, 'btn small')}
        </div>
      </li>`;
    };

    const sectionHtml = sec => {
      const doms = [...tree[sec].keys()].sort((a, b) => ord(domainOrder, a) - ord(domainOrder, b));
      if (!doms.length) return '';
      const secStats = list.filter(s => s.section === sec);
      const sn = secStats.reduce((x, s) => x + s.attempts, 0), sc = secStats.reduce((x, s) => x + s.correct, 0);
      return `<section class="ins-section">
        <div class="ins-section-head"><h3>${esc(sectionName(sec))}</h3>
          <span class="ins-sub">${sn ? `${pct(sc / sn)}% of ${sn} · pace ${PACE[sec]}s per question` : `pace ${PACE[sec]}s per question`}</span></div>
        ${doms.map(d => {
          const ts = tree[sec].get(d).sort((a, b) => ord(skillOrder, a) - ord(skillOrder, b) || displayName(a).localeCompare(displayName(b)));
          const ds = ts.map(t => stats.get(t)).filter(Boolean);
          const dn = ds.reduce((x, s) => x + s.attempts, 0), dc = ds.reduce((x, s) => x + s.correct, 0);
          return `<div class="ins-domain">
            <div class="ins-domain-head"><span>${esc(d === '_other' ? 'Other skills' : domainName(d))}</span>
              <span class="ins-sub">${dn ? pct(dc / dn) + '% correct' : 'no answers yet'}</span></div>
            <ul class="ins-skills">${ts.map(skillRow).join('')}</ul>
          </div>`;
        }).join('')}
      </section>`;
    };

    el.innerHTML = `
      <div class="ins-screen">
        <div class="ins-screen-head">
          <h2>Your Weak Spots</h2>
          <p class="ins-sub">${total ? `Based on ${total} answers across ${answeredSkills} skills${overallAcc != null ? ` · ${pct(overallAcc)}% correct overall` : ''}.` : 'Answer some questions and this page fills in.'}
          A skill needs ${MIN_ATTEMPTS} answers before we rank it.</p>
        </div>
        <div class="ins-card">
          <div class="ins-card-head"><span class="ins-eyebrow">Fix these first</span></div>
          ${focus}
        </div>
        ${slow.length ? `<div class="ins-card">
          <div class="ins-card-head"><span class="ins-eyebrow">Slow spots</span><span class="ins-sub">R&amp;W ${PACE.rw}s · Math ${PACE.math}s per question</span></div>
          <ul class="ins-pace">${slow.map(paceLine).join('')}</ul>
        </div>` : ''}
        ${sectionHtml('rw')}
        ${sectionHtml('math')}
      </div>`;
  }

  function openScreen() { go('screen-insights'); }   // 'screen:shown' renders it

  // ---------- wiring ----------
  registerScreen('insights', 'Your Weak Spots');

  document.addEventListener('click', e => {
    const drill = e.target.closest('[data-ins-drill]');
    if (drill) { e.preventDefault(); startSkillDrill(drill.dataset.insDrill); return; }
    const open = e.target.closest('[data-ins-open]');
    if (open) { e.preventDefault(); openScreen(); }
  });

  on('questions:loaded', () => {
    indexBank();
    renderHome();
    const scr = document.getElementById('screen-insights');
    if (scr && !scr.hidden) renderScreen();
  });
  on('home:refresh', renderHome);
  on('session:finished', ({ rows, session } = {}) => {
    lastRows = rows && rows.length ? rows : rowsFromSession(session);
    renderResults(lastRows);   // full tests reach the results screen without 'results:shown'
  });
  on('results:shown', ({ session } = {}) => {
    renderResults(lastRows && lastRows.length ? lastRows : rowsFromSession(session));
    lastRows = null;
  });
  on('screen:shown', id => { if (id === 'screen-insights') renderScreen(); });
  on('paywall:changed', () => {   // login / pass / Pay later: locked rows change
    renderHome();
    const scr = document.getElementById('screen-insights');
    if (scr && !scr.hidden) renderScreen();
  });

  window.getSkillStats = getSkillStats;
  window.getWeakSkills = getWeakSkills;
  window.buildSkillDrill = (topic, n = DRILL_SIZE) => buildSkillDrill(topic, n);
  window.startSkillDrill = startSkillDrill;
})();
