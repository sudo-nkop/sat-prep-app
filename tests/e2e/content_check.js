// Content: renders every question (passage, prompt, choices, explanation, rationales) the way the
// quiz does and flags KaTeX errors, unrendered $...$, leftover [[X]] markers, broken tables and
// prompts that refer to a passage/table/graph that isn't shown. Also writes a random sample of
// questions to $SAMPLE_OUT (default /tmp/daybreak-content-sample.txt) for a human read-through.
// Server: ADMIN_TOKEN=qa-admin python3 server/app.py --port 8765 --db /tmp/qa.db
// Run:    BASE_URL=http://localhost:8765 SAMPLE=60 node tests/e2e/content_check.js
'use strict';
const fs = require('fs');
const L = require('./lib');
const { check, section } = L;

(async () => {
  const browser = await L.launch();
  try {
    const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
    section('Render scan of the whole bank');
    const res = await page.evaluate(() => {
      const box = document.createElement('div');
      document.body.appendChild(box);
      const issues = [];
      const add = (q, kind, detail) => issues.push({ id: q.id, kind, detail: String(detail || '').slice(0, 120) });
      for (const q of allQuestions) {
        const parts = [['passage', q.passage ? renderRichText(q.passage) : ''], ['prompt', renderRichText(q.prompt)],
          ['choices', q.choices ? Object.values(q.choices).map(c => `<span>${escapeHtml(c)}</span>`).join(' ') : ''], ['explanation', explanationHtml(q)]];
        for (const [where, html] of parts) {
          if (!html) continue;
          box.innerHTML = html;
          renderMath(box);
          if (box.querySelector('.katex-error')) add(q, 'katex-error', where + ': ' + box.querySelector('.katex-error').textContent);
          // text left with an odd number of unescaped $ after rendering = unbalanced math delimiters
          const plain = box.cloneNode(true);
          plain.querySelectorAll('.katex').forEach(k => k.remove());
          const txt = plain.textContent;
          if (/[\\^_{}]|\$/.test(txt) && /\$|\\[a-z]+\{|\\frac|\^\{/.test(txt)) add(q, 'unrendered-math', where + ': ' + (txt.match(/.{0,30}(\$|\\[a-z]+).{0,40}/) || [txt.slice(0, 60)])[0]);
          if (/\[\[[A-D]\]\]/.test(box.textContent)) add(q, 'raw-citation', where);
          if (/^\s*\|.*\|\s*$/m.test(box.textContent)) add(q, 'raw-table', where);
        }
        const p = (q.prompt || '').toLowerCase();
        if (!q.passage && /\b(the text|the passage|the table|the notes|text 1|the student's notes|graph shown|table shown|shown above|shown below)\b/.test(p) && !/\|/.test(q.prompt)) add(q, 'missing-passage', q.prompt.slice(0, 100));
        if (!isFreeResponse(q)) {
          const vals = Object.values(q.choices).map(v => String(v).trim().toLowerCase());
          if (new Set(vals).size !== vals.length) add(q, 'duplicate-choices', vals.join(' | '));
          if (q.choices[q.answer] == null) add(q, 'answer-not-a-choice', q.answer);
          ['A', 'B', 'C', 'D'].filter(l => q.choices[l] != null && l !== q.answer).forEach(l => { if (!(q.rationales || {})[l]) add(q, 'missing-rationale', l); });
        } else if (Number.isNaN(parseNumeric(String(q.answer)))) add(q, 'fr-answer-not-numeric', q.answer);
      }
      box.remove();
      return { n: allQuestions.length, issues };
    });
    const byKind = {};
    res.issues.forEach(i => { (byKind[i.kind] = byKind[i.kind] || []).push(i); });
    console.log('  info issue counts: ' + JSON.stringify(Object.fromEntries(Object.entries(byKind).map(([k, v]) => [k, v.length]))));
    for (const kind of ['katex-error', 'unrendered-math', 'raw-citation', 'raw-table', 'missing-passage', 'duplicate-choices', 'answer-not-a-choice', 'missing-rationale', 'fr-answer-not-numeric']) {
      check(!(byKind[kind] || []).length, `${res.n} questions: no ${kind}`, (byKind[kind] || []).slice(0, 8));
    }

    section('Random sample for a human read-through');
    const n = Number(process.env.SAMPLE || 60);
    const out = process.env.SAMPLE_OUT || '/tmp/daybreak-content-sample.txt';
    const sample = await page.evaluate(n => {
      // stratified: each (section, difficulty) cell gets n/6
      const cells = {};
      allQuestions.forEach(q => { const k = q.section + q.difficulty; (cells[k] = cells[k] || []).push(q); });
      const pick = [];
      Object.keys(cells).sort().forEach(k => { const c = shuffle(cells[k]); pick.push(...c.slice(0, Math.ceil(n / 6))); });
      return pick.slice(0, n).map(q => ({ id: q.id, section: q.section, difficulty: q.difficulty, topic: q.topic, type: q.type || 'mc', passage: q.passage || '', prompt: q.prompt, choices: q.choices || null, answer: q.answer, accept: q.accept || null, explanation: q.explanation, rationales: q.rationales || {} }));
    }, n);
    fs.writeFileSync(out, sample.map((q, i) => [
      `=== ${i + 1}. ${q.id} · ${q.section} · difficulty ${q.difficulty} · ${q.topic} · ${q.type}`,
      q.passage ? 'PASSAGE: ' + q.passage : '',
      'PROMPT: ' + q.prompt,
      q.choices ? Object.entries(q.choices).map(([k, v]) => `  ${k}) ${v}`).join('\n') : '',
      'ANSWER: ' + q.answer + (q.accept ? '  (also: ' + q.accept.join(', ') + ')' : ''),
      'EXPLANATION: ' + q.explanation,
      Object.entries(q.rationales).map(([k, v]) => `  why not ${k}: ${v}`).join('\n'),
    ].filter(Boolean).join('\n')).join('\n\n'));
    console.log(`  info wrote ${sample.length} questions to ${out}`);
    await ctx.close();
  } finally {
    await browser.close();
    L.done();
  }
})();
