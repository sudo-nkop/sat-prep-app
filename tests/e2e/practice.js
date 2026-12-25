// Practice, free response, explanations after shuffling, report, search, cheatsheets,
// weak topics, timed sections and Endless.
// Server: ADMIN_TOKEN=qa-admin python3 server/app.py --port 8765 --db /tmp/qa.db
// Run:    BASE_URL=http://localhost:8765 node tests/e2e/practice.js
'use strict';
const L = require('./lib');
const { check, section } = L;

(async () => {
  const browser = await L.launch();
  try {
    section('Practice: MC flow, skip, results, back from results');
    {
      const { page, errors, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      await page.click('[data-go="screen-practice-setup"]');
      await page.selectOption('#practice-section', 'math');
      await page.selectOption('#practice-count', '5');
      check((await L.text(page, '#unseen-count-label')).includes('available'), 'available count shown', await L.text(page, '#unseen-count-label'));
      await page.click('#practice-start');
      check(await L.visible(page, '#screen-quiz'), 'practice starts');
      // Submit with nothing picked: an in-app message, not a native alert
      const q0 = await page.evaluate(() => isFreeResponse(currentSession.questions[0]));
      await page.click('#quiz-submit');
      check(await page.locator('#app-toast.show').isVisible(), 'submit with no answer shows an in-app message');
      check(!errors.some(e => e.startsWith('native dialog')), 'no native alert on empty submit', errors);
      void q0;
      // Q1 correct
      await L.answerCurrent(page, true);
      await page.click('#quiz-submit');
      const v1 = await L.text(page, '#q-result');
      const ans1 = await page.evaluate(() => currentSession.questions[0].answer);
      check(v1.startsWith('Correct'), 'verdict Correct', v1);
      const h = await L.text(page, '#q-expl-h');
      check(h === `Why ${ans1} is right` || h === 'How to get it', 'explanation heading uses the displayed letter', [h, ans1]);
      await page.click('#quiz-next');
      // Q2 wrong
      await L.answerCurrent(page, false);
      await page.click('#quiz-submit');
      check((await L.text(page, '#q-result')).startsWith('Incorrect'), 'verdict Incorrect');
      await page.click('#quiz-next');
      // Q3 skip, Q4 skip, Q5 answer
      await page.click('#quiz-skip');
      await page.click('#quiz-skip');
      await L.answerCurrent(page, true);
      await page.click('#quiz-submit');
      await page.click('#quiz-finish');
      check(await L.visible(page, '#screen-results'), 'results shown');
      check((await L.text(page, '#result-score')).trim() === '2 / 5', 'score 2 / 5', await L.text(page, '#result-score'));
      const skippedShown = await page.$$eval('.review-item.unanswered', els => els.length);
      check(skippedShown === 2, 'two skipped items in review', skippedShown);
      // back from results must not reopen the finished quiz
      await page.click('#back-btn');
      check(await L.visible(page, '#screen-practice-setup'), 'back from results goes to Practice setup', await L.currentScreen(page));
      const hist = await L.ls(page, 'sat-app:history');
      check(hist.length === 1, 'session saved exactly once', hist.length);
      const log = await L.ls(page, 'sat-app:question-log');
      check(log.length === 5 && log.filter(r => r.result === 'Skipped').length === 2, 'log has 5 rows, 2 skipped', log.map(r => r.result));
      check(L.filterErrors(errors).length === 0, 'no console errors in practice', errors);
      await ctx.close();
    }

    section('Free response: fractions, decimals, negatives, accept lists');
    {
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      const cases = await page.evaluate(() => {
        const fr = allQuestions.filter(q => q.type === 'free-response');
        const find = f => fr.find(f);
        const frac = find(q => q.answer === '16/5' && (q.accept || []).includes('3.2')) || find(q => /^\d+\/\d+$/.test(q.answer) && (q.accept || []).length);
        const dec = find(q => q.answer === '2.5') || find(q => /^\d+\.\d+$/.test(q.answer));
        const neg = find(q => /^-\d+$/.test(q.answer));
        const negFrac = find(q => q.answer === '-3/2');
        const rep = find(q => q.answer === '2/3');
        return { frac: frac && frac.id, dec: dec && dec.id, neg: neg && neg.id, negFrac: negFrac && negFrac.id, rep: rep && rep.id };
      });
      const tryAnswer = async (id, input) => page.evaluate(([qid, val]) => {
        startQuestionSet([questionById.get(qid)], { label: 'FR' });
        const inp = document.querySelector('.fr-input');
        inp.value = val; inp.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('quiz-submit').click();
        const r = document.getElementById('q-result').innerText;
        back();
        return r.startsWith('Correct');
      }, [id, input]);
      const q = id => page.evaluate(i => ({ a: questionById.get(i).answer, acc: questionById.get(i).accept }), id);
      const fa = await q(cases.frac);
      check(await tryAnswer(cases.frac, fa.a), `fraction ${fa.a} accepted as typed`);
      for (const alt of fa.acc || []) check(await tryAnswer(cases.frac, alt), `fraction ${fa.a}: accept-list value ${alt}`);
      check(await tryAnswer(cases.frac, ' ' + fa.a.replace('/', ' / ') + ' '), 'spaces around the fraction are ignored');
      const da = await q(cases.dec);
      check(await tryAnswer(cases.dec, da.a), `decimal ${da.a}`);
      check(await tryAnswer(cases.dec, da.a.replace(/^0/, '')), `decimal without leading zero (${da.a.replace(/^0/, '')})`);
      check(!(await tryAnswer(cases.dec, '999')), 'wrong decimal rejected');
      const na = await q(cases.neg);
      check(await tryAnswer(cases.neg, na.a), `negative ${na.a}`);
      check(!(await tryAnswer(cases.neg, na.a.slice(1))), 'negative answer without the sign rejected');
      if (cases.negFrac) {
        check(await tryAnswer(cases.negFrac, '-3/2'), 'negative fraction -3/2');
        check(await tryAnswer(cases.negFrac, '-1.5'), 'negative fraction as -1.5');
      }
      if (cases.rep) {
        check(await tryAnswer(cases.rep, '.6667'), '2/3 as .6667 (accept list)');
        check(await tryAnswer(cases.rep, '0.667'), '2/3 as 0.667 (accept list)');
      }
      const typed = await page.evaluate(() => {
        const ok = (answer, given, accept) => isCorrectAnswer({ type: 'free-response', answer, accept }, given);
        return {
          right: [ok('1200', '1,200'), ok('1/2', '0,5'), ok('-5', '\u22125'), ok('-3/2', '\u20131,5'), ok('2/3', '0,6667'), ok('1/8', '0,125'), ok('1234567', '1,234,567')],
          wrong: [ok('1200', '1,20'), ok('5', '-5'), ok('2/3', '0,66'), ok('12', '1,2'), ok('12', '1,,2'), ok('5', ',')],
          keypad: document.querySelector('.fr-input').inputMode,
        };
      });
      check(typed.right.every(x => x === true), 'thousands commas, decimal commas and other minus signs are read', typed.right);
      check(typed.wrong.every(x => x === false), 'wrong numbers with commas stay wrong', typed.wrong);
      check(typed.keypad !== 'decimal', 'phones show a keyboard that has a minus key', typed.keypad);
      // Enter key submits
      const entered = await page.evaluate(id => {
        startQuestionSet([questionById.get(id)], { label: 'FR' });
        const inp = document.querySelector('.fr-input');
        inp.value = questionById.get(id).answer; inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const ok = !document.getElementById('q-explanation').hidden;
        back();
        return ok;
      }, cases.neg);
      check(entered, 'Enter submits a free-response answer');
      await ctx.close();
    }

    section('Enter in a timed test moves on and never shows the answer');
    {
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      const press = async last => {
        await page.evaluate(last => {
          startTest('math');
          const fr = allQuestions.filter(isFreeResponse).slice(0, 2);
          const s = currentSession;
          s.questions.splice(last ? s.questions.length - 1 : 0, 1, fr[0]);
          s.idx = last ? s.questions.length - 1 : 0;
          renderQuiz();
        }, last);
        await page.fill('.fr-input', '999');
        await page.press('.fr-input', 'Enter');
        return page.evaluate(() => ({ idx: currentSession.idx, n: currentSession.questions.length, given: currentSession.answers.filter(Boolean),
          shown: /Correct answer/.test(document.getElementById('screen-quiz').innerText), answered: getStats().answered }));
      };
      const first = await press(false), end = await press(true);
      check(first.idx === 1 && first.given[0] === '999', 'Enter keeps the answer and goes to the next question', first);
      check(!first.shown && first.answered === 0, 'no answer shown and nothing counted yet', first);
      check(end.idx === end.n - 1 && !end.shown && end.answered === 0, 'on the last question Enter does nothing', end);
      await ctx.close();
    }

    section('Leaving a practice set early, or closing the app, keeps the answers');
    {
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      const answer = async n => {
        for (let i = 0; i < n; i++) { await L.answerCurrent(page, i % 2 === 0); await page.click('#quiz-submit'); if (i < n - 1) await page.click('#quiz-next'); }
      };
      const start = () => page.evaluate(() => { go('screen-practice-setup'); startQuestionSet(allQuestions.slice(0, 10), { label: 'Early' }); });
      const saved = async () => ({ hist: (await L.ls(page, 'sat-app:history')) || [], log: (await L.ls(page, 'sat-app:question-log')) || [] });
      await start();
      await page.click('#quiz-exit-btn');
      check(await L.visible(page, '#screen-practice-setup') && !(await saved()).hist.length, 'leaving with nothing answered saves nothing');
      await start(); await answer(3);
      await page.click('#quiz-exit-btn');
      let got = await saved();
      check(await L.visible(page, '#screen-results') && (await L.text(page, '#result-score')).trim() === '2 / 3', 'leaving after 3 answers shows results for those 3', await L.text(page, '#result-score'));
      check(got.hist.length === 1 && got.hist[0].total === 3 && got.log.length === 3, 'they are in History and the question log', got);
      await start(); await answer(2);
      await page.reload(); await L.waitReady(page);
      got = await saved();
      check(got.hist.length === 2 && got.hist[0].total === 2 && got.hist[0].score === 1 && got.log.length === 5, 'a set cut off by a reload is saved on the next start', got);
      await page.reload(); await L.waitReady(page);
      check((await saved()).hist.length === 2, 'and only once', (await saved()).hist.length);
      check((await L.ls(page, 'sat-app:stats')).answered === 5, 'lifetime total counts each answer once');
      // Another tab opens while a set is still running here.
      await start(); await answer(2);
      const other = await ctx.newPage(); await other.goto(L.BASE + '/'); await L.waitReady(other); await other.close();
      await page.click('#quiz-exit-btn');
      got = await saved();
      check(got.hist.length === 3 && got.log.length === 7, 'a second tab does not make the set count twice', [got.hist.length, got.log.length]);
      // Endless: "Leave without saving" still means that.
      await page.evaluate(() => startEndless()); await answer(1);
      await page.click('#quiz-exit-btn'); await page.click('#confirm-ok'); await page.waitForTimeout(250);
      await page.reload(); await L.waitReady(page);
      check((await saved()).hist.length === 3, 'Endless left without saving is not brought back');
      await ctx.close();
    }
    {
      const day = await L.openApp(browser, { storage: { 'sat-app:plan': { v: 1, testDate: '2026-03-14', booked: true, target: 1300, minutes: 30, startDate: '2026-01-05', createdAt: '2026-01-05' } }, date: '2026-01-06T10:00:00' });
      const p = day.page;
      await p.evaluate(() => { const s = startQuestionSet(allQuestions.slice(0, 20), { source: 'plan' }); s.planDate = '2026-01-06'; });
      await L.answerCurrent(p, true); await p.click('#quiz-submit'); await p.click('#quiz-exit-btn');
      const rec = (await L.ls(p, 'sat-app:plan-progress')).days['2026-01-06'];
      check(rec && !rec.done && rec.total === 20, 'one answer out of 20 does not complete the plan\'s day', rec);
      await day.ctx.close();
    }

    section('Explanations after shuffling: [[X]] citations and rationales use displayed letters');
    {
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      const res = await page.evaluate(() => {
        const plain = s => String(s).replace(/\$[^$]*\$/g, ' ').replace(/\s+/g, ' ').trim();
        const norm = s => String(s).replace(/\s+/g, ' ');
        const mc = allQuestions.filter(q => !isFreeResponse(q));
        // The bank currently has no [[X]] citations; sample them when present, else any MC question.
        const cited = mc.filter(q => /\[\[[A-D]\]\]/.test(q.explanation + Object.values(q.rationales || {}).join(' ')));
        const from = cited.length >= 50 ? cited : mc;
        const sample = [];
        for (let i = 0; i < 400; i++) sample.push(from[Math.floor(Math.random() * from.length)]);
        const bad = [];
        let citations = 0, rationales = 0;
        for (const orig of sample) {
          const s = startQuestionSet([orig], { label: 'map' });
          const q = s.questions[0];
          const wrong = ['A', 'B', 'C', 'D'].find(l => q.choices[l] != null && l !== q.answer);
          document.querySelector(`#q-choices .choice[data-letter="${wrong}"]`).click();
          document.getElementById('quiz-submit').click();
          // the displayed answer's text equals the original key's text
          if (q.choices[q.answer] !== orig.choices[orig.answer]) bad.push([orig.id, 'answer text']);
          const heading = document.getElementById('q-expl-h').innerText;
          if (heading !== `Why ${q.answer} is right`) bad.push([orig.id, 'heading', heading, q.answer]);
          // each [[X]] -> the displayed letter of choice X, at the same spot in the rendered text
          const mainText = norm(document.querySelector('#q-explanation-text .expl-main').innerText);
          const parts = orig.explanation.split(/\[\[([A-D])\]\]/);
          for (let k = 1; k < parts.length; k += 2) {
            const before = parts[k - 1];
            if (/[$\\|]/.test(before.slice(-20))) continue;   // math or table right before: can't compare text
            const ctxText = norm(before.slice(-14)).trimStart();
            const expect = ctxText + q.letterMap[parts[k]];
            citations++;
            if (ctxText.length >= 4 && !mainText.includes(expect)) bad.push([orig.id, 'citation', expect]);
          }
          // rationale list: letter L shows the rationale of the original choice now shown as L
          document.querySelectorAll('#q-explanation-text .expl-rationales li').forEach(li => {
            const L = li.querySelector('.expl-letter').innerText.trim();
            const o = Object.keys(q.letterMap).find(k => q.letterMap[k] === L);
            if (L === q.answer) bad.push([orig.id, 'rationale for the correct answer listed']);
            const want = plain(String(orig.rationales[o] || '').replace(/\[\[([A-D])\]\]/g, (_, x) => q.letterMap[x])).slice(0, 30);
            rationales++;
            if (!/\$/.test(String(orig.rationales[o] || '').slice(0, 40)) && want.length >= 12 && !/[\\{}^_|]/.test(want) && !norm(li.innerText).includes(want.slice(0, 20))) bad.push([orig.id, 'rationale', L, want]);
          });
          // choice tag: the picked wrong choice says "Your answer", the key says "Correct"
          const tagOf = l => (document.querySelector(`#q-choices .choice[data-letter="${l}"] .choice-tag`) || {}).innerText;
          if (tagOf(q.answer) !== 'Correct' || tagOf(wrong) !== 'Your answer') bad.push([orig.id, 'tags']);
          back();
        }
        return { n: sample.length, citations, rationales, bad: bad.slice(0, 15), badCount: bad.length, citedInBank: cited.length };
      });
      console.log('  (questions with [[X]] citations in the bank: ' + res.citedInBank + ')');
      check(res.badCount === 0, `${res.n} shuffled questions: ${res.citations} citations and ${res.rationales} rationales map to displayed letters`, res.bad);
      await ctx.close();
    }

    section('Report button -> server -> /api/admin/reports');
    {
      const { page, ctx, errors } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      const qid = await page.evaluate(() => { startQuestionSet(allQuestions.slice(100, 101), { label: 'r' }); return currentSession.questions[0].id; });
      await page.click('#quiz-report');
      check(await L.visible(page, '#report-overlay .db-sheet'), 'report sheet opens');
      await page.check('input[name=reason][value=typo]');
      const msg = 'QA typo report ' + Date.now();
      await page.fill('#report-overlay textarea[name=message]', msg);
      await page.click('#report-overlay button[type=submit]');
      await page.waitForSelector('#db-thanks-title', { timeout: 10000 });
      check((await L.text(page, '#db-thanks-body')).includes('report is in'), 'report sent (not queued)');
      const r = await page.evaluate(async t => (await fetch('/api/admin/reports?status=all', { headers: { Authorization: 'Bearer ' + t } })).json(), L.ADMIN_TOKEN);
      const found = (r.reports || []).find(x => x.message === msg);
      check(found && found.questionId === qid && found.reason === 'typo', 'report visible to admin with question id', found);
      await page.click('#db-thanks-title ~ [data-report-close]').catch(() => page.click('[data-report-close]'));
      check(L.filterErrors(errors).length === 0, 'no console errors around reporting', errors);
      await ctx.close();
    }

    section('Search and cheatsheets');
    {
      const { page, ctx, errors } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      await page.click('#search-btn');
      await page.fill('#search-input', 'circle radius');
      await page.waitForTimeout(400);
      const n = await page.$$eval('#search-results .sr-item', els => els.length);
      check(n > 0, 'search finds "circle radius"', n);
      await page.click('.sf-btn[data-sf="rw"]');
      const nrw = await page.$$eval('#search-results .sr-item', els => els.length);
      check(nrw < n, 'R&W filter narrows results', [n, nrw]);
      await page.click('.sf-btn[data-sf="math"]');
      await page.click('#search-practice-btn');
      check(await L.visible(page, '#screen-quiz'), 'practice matched questions starts a quiz');
      const allMatch = await page.evaluate(() => currentSession.questions.every(q => q.section === 'math'));
      check(allMatch, 'search practice keeps the Math filter');
      await page.click('#quiz-exit-btn');
      await page.click('[data-go="screen-cheatsheets"]');
      const cards = await page.$$eval('.cheat-card', els => els.map(e => e.dataset.id));
      check(cards.length === 10, 'cheatsheet list', cards);
      for (const id of cards) {
        await page.click(`.cheat-card[data-id="${id}"]`);
        await page.waitForSelector('.cs-body > section', { timeout: 5000 }).catch(() => {});
        const r = await page.evaluate(() => {
          const c = document.getElementById('cheatsheet-content');
          return {
            sections: c.querySelectorAll('.cs-body > section').length,
            jumps: c.querySelectorAll('.cs-jump button').length,
            katexErrors: c.querySelectorAll('.katex-error').length,
            overflow: document.documentElement.scrollWidth > innerWidth
              || [...c.querySelectorAll('.cs-rule, .cs-body > section')].some(e => e.scrollWidth > e.clientWidth + 1),
          };
        });
        check(r.sections >= 6 && r.jumps === r.sections && !r.katexErrors && !r.overflow, `cheatsheet ${id} renders cleanly`, r);
        await page.click('#back-btn');
        check(await L.visible(page, '#cheatsheet-list'), `back from cheatsheet ${id} returns to the list`, await L.currentScreen(page));
        if (!(await L.visible(page, '#cheatsheet-list'))) await page.click('[data-go="screen-cheatsheets"]');
      }
      check(L.filterErrors(errors).length === 0, 'no console errors in search / cheatsheets', errors);
      await ctx.close();
    }

    section('Weak topics after a mixed run');
    {
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      // 40 answers: wrong on every 'boundaries' question, right on everything else
      await page.evaluate(() => {
        const a = allQuestions.filter(q => q.topic === 'boundaries' && !isFreeResponse(q)).slice(0, 12);
        const b = allQuestions.filter(q => q.topic === 'circles' && !isFreeResponse(q)).slice(0, 14);
        const c = allQuestions.filter(q => q.topic === 'words-in-context' && !isFreeResponse(q)).slice(0, 14);
        startQuestionSet([...a, ...b, ...c], { label: 'mixed' });
      });
      const total = await page.evaluate(() => currentSession.questions.length);
      for (let i = 0; i < total; i++) {
        const info = await page.evaluate(() => currentSession.questions[currentSession.idx].topic);
        // boundaries: 9 wrong, 3 right; circles: 4 wrong; words-in-context all right
        const cnt = await page.evaluate(t => currentSession.questions.slice(0, currentSession.idx).filter(q => q.topic === t).length, info);
        const wrong = info === 'boundaries' ? cnt < 9 : info === 'circles' ? cnt < 4 : false;
        await L.answerCurrent(page, !wrong);
        await page.click('#quiz-submit');
        if (i < total - 1) await page.click('#quiz-next'); else await page.click('#quiz-finish');
      }
      // compare the headline with the log
      const fromLog = await page.evaluate(() => {
        const rows = getQuestionLog().filter(r => r.topic === 'boundaries' && r.result !== 'Skipped');
        return Math.round(rows.filter(r => r.result === 'Incorrect').length / rows.length * 100);
      });
      await page.click('#screen-results [data-go="screen-home"]');
      const card = await L.text(page, '#home-insights-card');
      check(fromLog === 75 && card.includes(`You miss ${fromLog}% of Boundaries`), `home card "You miss ${fromLog}% of Boundaries" matches the log (9/12)`, card.slice(0, 100));
      await page.click('[data-go="screen-insights"]');
      const scr = await L.text(page, '#screen-insights');
      check(scr.includes('You miss 75% of Boundaries') && /Circles/.test(scr), 'Weak Spots screen lists Boundaries first and Circles', scr.slice(0, 300));
      await page.click('#screen-insights [data-ins-drill="boundaries"]');
      const drill = await page.evaluate(() => {
        const qs = currentSession.questions;
        const log = getQuestionLog();
        const last = new Map(); log.forEach(r => last.set(r.id, r.result));
        return { n: qs.length, topics: [...new Set(qs.map(q => q.topic))], missed: qs.filter(q => last.get(q.id) === 'Incorrect').length,
          unseen: qs.filter(q => !last.has(q.id)).length, correctBefore: qs.filter(q => last.get(q.id) === 'Correct').length };
      });
      check(drill.n === 10 && drill.topics.join() === 'boundaries', 'drill: 10 Boundaries questions only', drill);
      check(drill.missed === 9 && drill.unseen === 1 && drill.correctBefore === 0, 'drill puts all 9 missed first, then unseen, none already right', drill);
      await ctx.close();
    }

    section('Decimal entries for fraction keys; fraction size; meta row');
    {
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN, viewport: { width: 360, height: 740 } });
      const bad = await page.evaluate(() => {
        const cases = [
          ['-2/3', ['-0.666', '-0.667', '-.6666', '-.6667', '-0.66666667', '-4/6'], ['-0.66', '-0.67', '-.666', '0.666', '-0.665', '-0.668']],
          ['10/3', ['3.333', '3.3333', '10/3'], ['3.33', '3.3', '3.334', '-3.333']],
          ['5/16', ['.3125', '0.3125', '0.312', '0.313'], ['.312', '0.31', '0.314']],
          ['1/8', ['.125', '0.125', '.1250'], ['0.126', '.12', '0.13']],
          ['0.4', ['.4', '2/5'], ['0.401', '0.399']],
        ];
        return cases.flatMap(([answer, yes, no]) => [...yes.filter(a => !isCorrectAnswer({ type: 'free-response', answer }, a)), ...no.filter(a => isCorrectAnswer({ type: 'free-response', answer }, a)).map(a => 'accepted ' + a)].map(x => answer + ': ' + x));
      });
      check(!bad.length, 'a cut-off decimal must fill the box, like on the SAT', bad);
      const frac = await page.evaluate(() => {
        const q = allQuestions.find(x => x.section === 'math' && x.choices && Object.values(x.choices).every(c => /^\$\\frac\{\d+\}\{\d+\}\$$/.test(c)));
        startQuestionSet([q]);
        const c = document.querySelector('#q-choices .ctxt'), f = c.querySelector('.mfrac');
        return { small: !!c.querySelector('.mfrac .mtight'), h: f && f.getBoundingClientRect().height, wide: document.documentElement.scrollWidth };
      });
      check(frac.h > 0 && !frac.small && frac.wide <= 360, 'fractions in choices are full size', frac);
      const rows = await page.evaluate(() => {
        currentSession = null;
        startTest('mixed');
        const top = id => { const r = document.getElementById(id).getBoundingClientRect(); return r.top + r.height / 2; };
        const out = [];
        for (const d of [1, 2, 3]) {
          currentSession.questions[0].difficulty = d;
          currentSession.flagged = new Set([0]);
          renderQuiz();
          out.push(Math.abs(top('quiz-report') - top('quiz-mark-review')) < 2);
        }
        return out;
      });
      check(rows.every(Boolean), 'at 360 px the Report flag stays on the same line', rows);
      await ctx.close();
    }

    section('Timed sections and Endless');
    {
      const { page, ctx, errors } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      await page.click('[data-go="screen-test-setup"]');
      await page.click('[data-test="mixed"]');
      const info = await page.evaluate(() => ({ n: currentSession.questions.length, dur: currentSession.durationMs }));
      check(info.n === 15 && info.dur === 20 * 60000, 'mini test: 15 questions, 20 min', info);
      check(await L.visible(page, '#quiz-timer'), 'timer visible');
      check(await L.visible(page, '#quiz-mark-review'), 'Mark for Review shown in tests');
      await page.click('#quiz-mark-review');
      check(await page.locator('#quiz-strip .qb.is-marked').count() === 1, 'marked question shows in the strip');
      await L.answerCurrent(page, true);
      await page.locator('#quiz-strip .qb').nth(5).click();
      check(await page.evaluate(() => currentSession.idx) === 5, 'strip jumps to question 6');
      await page.click('#quiz-timer-toggle');
      check((await L.text(page, '#quiz-timer')) === 'Show', 'timer can be hidden');
      // expire the timer
      await page.evaluate(() => { currentSession.deadline = Date.now() - 1; });
      await page.waitForSelector('#screen-results:not([hidden])', { timeout: 3000 });
      check((await L.text(page, '#result-time')).includes('time expired'), 'timer expiry auto-submits and says so');
      const h = await L.ls(page, 'sat-app:history');
      check(h[0].mode === 'test' && h[0].kind === 'mixed' && h[0].total === 15, 'timed section saved to history', h[0]);
      // leaving a timed section asks first
      await page.click('#screen-results [data-go="screen-home"]');
      await page.click('[data-go="screen-test-setup"]');
      await page.click('[data-test="rw"]');
      await page.click('#quiz-exit-btn');
      check(await page.locator('#confirm-dialog[open]').isVisible(), 'leaving a timed section asks first (in-app dialog)');
      await page.click('#confirm-cancel'); await page.waitForTimeout(250);
      check(await L.visible(page, '#screen-quiz'), 'Keep going stays in the test');
      await page.click('#quiz-exit-btn');
      await page.click('#confirm-ok'); await page.waitForTimeout(250);
      check(await L.visible(page, '#screen-test-setup'), 'Leave test returns to Timed tests');
      check(await page.evaluate(() => timerHandle === null), 'timer stopped after leaving');

      // the review screen keeps the clock running and submits at zero
      await page.click('[data-test="mixed"]');
      await page.locator('#quiz-strip .qb').last().click();
      await page.click('#quiz-finish');
      check(await L.visible(page, '#pre-review-timer'), 'review screen shows the clock');
      const t1 = await L.text(page, '#pre-review-time');
      await page.waitForTimeout(1600);
      const t2 = await L.text(page, '#pre-review-time');
      check(/^\d\d:\d\d$/.test(t2) && t2 < t1, 'the clock keeps counting on the review screen', [t1, t2]);
      await page.locator('#pre-review-grid .qb').nth(2).click();
      check(await page.evaluate(() => currentSession.idx === 2 && !!timerHandle) && await L.visible(page, '#quiz-timer'), 'back in the test with the clock running');
      await page.click('#quiz-timer-toggle');
      await page.locator('#quiz-strip .qb').last().click();
      await page.click('#quiz-finish');
      check(!(await L.visible(page, '#pre-review-timer')), 'a hidden timer stays hidden on the review screen');
      await page.evaluate(() => { currentSession.deadline = Date.now() - 1; });
      await page.waitForSelector('#screen-results:not([hidden])', { timeout: 3000 });
      check((await L.text(page, '#result-time')).includes('time expired') && await page.evaluate(() => timerHandle === null), 'time running out on the review screen submits the section');
      await page.click('#screen-results [data-go="screen-home"]');
      await page.click('[data-go="screen-test-setup"]');

      // Endless
      await page.click('#back-btn');
      await page.click('[data-go="screen-endless-setup"]');
      const opt = await page.$$eval('#endless-topic option', os => os.map(o => o.textContent));
      check(!opt.some(t => /-/.test(t) && /^[a-z]/.test(t)), 'Endless topic list uses skill names, not slugs', opt.slice(0, 6));
      await page.selectOption('#endless-section', 'rw');
      await page.selectOption('#endless-section', 'math');
      await page.selectOption('#endless-topic', { index: 1 });
      const topic = await page.inputValue('#endless-topic');
      check(topic !== 'all', 'Endless topic stays selected after section changes', topic);
      await page.click('#endless-start');
      await page.click('#quiz-finish');
      await page.click('#confirm-ok'); await page.waitForTimeout(250);
      check(await page.locator('#app-toast.show').isVisible() && await L.visible(page, '#screen-quiz'), 'ending Endless with no answers explains why (in-app)');
      for (let i = 0; i < 3; i++) { await L.answerCurrent(page, i !== 1); await page.click('#quiz-submit'); await page.click('#quiz-next'); }
      const allTopic = await page.evaluate(t => currentSession.questions.slice(0, 4).every(q => q.topic === t), topic);
      check(allTopic, 'Endless keeps to the chosen topic');
      await page.click('#quiz-finish');
      await page.click('#confirm-ok'); await page.waitForTimeout(250);
      check((await L.text(page, '#result-score')).trim() === '2 / 3', 'Endless results count only answered questions', await L.text(page, '#result-score'));
      check(L.filterErrors(errors).filter(e => !e.includes('native dialog')).length === 0 && !errors.some(e => e.startsWith('native dialog')), 'no console errors / native dialogs in tests and Endless', errors);
      await ctx.close();
    }
  } finally {
    await browser.close();
    L.done();
  }
})();
