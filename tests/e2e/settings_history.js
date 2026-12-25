// Settings (theme, accent contrast, import, reset) and History (list, CSV, delete).
// Server: ADMIN_TOKEN=qa-admin python3 server/app.py --port 8765 --db /tmp/qa.db
// Run:    BASE_URL=http://localhost:8765 node tests/e2e/settings_history.js
'use strict';
const fs = require('fs');
const L = require('./lib');
const { check, section } = L;

(async () => {
  const browser = await L.launch();
  try {
    section('Theme: light, dark, system');
    {
      const { page, ctx, errors } = await L.openApp(browser, { storage: L.SKIPPED_PLAN, colorScheme: 'dark' });
      check(await page.evaluate(() => document.documentElement.dataset.theme) === 'light', 'default theme is light');
      await page.click('#settings-btn');
      await page.selectOption('#theme-select', 'dark');
      const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      check(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark' && bg !== 'rgb(241, 243, 248)', 'dark theme applies', bg);
      const opts = await page.$$eval('#theme-select option', os => os.map(o => o.value));
      check(opts.includes('system'), 'theme offers "Match device"', opts);
      if (opts.includes('system')) {
        await page.selectOption('#theme-select', 'system');
        check(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'system follows a dark device');
        await page.emulateMedia({ colorScheme: 'light' });
        await page.waitForTimeout(100);
        check(await page.evaluate(() => document.documentElement.dataset.theme) === 'light', 'system switches live when the device goes light');
        await page.reload(); await L.waitReady(page);
        check(await page.inputValue('#theme-select') === 'system', 'system choice persists');
      }
      check(L.filterErrors(errors).length === 0, 'no console errors (theme)', errors);
      await ctx.close();
    }

    section('Custom accent keeps text readable');
    {
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      const results = await page.evaluate(() => {
        const out = [];
        for (const theme of ['light', 'dark']) {
          applyTheme(theme);
          for (const hex of ['#ffff00', '#00ff00', '#808080', '#0000ff', '#ff00ff', '#111111', '#f0f0f0', '#7f7fff', '#ff7f00']) {
            applyAccentColor(hex);
            const css = getComputedStyle(document.documentElement);
            const ink = css.getPropertyValue('--accent-ink').trim(), on = css.getPropertyValue('--on-accent').trim();
            const surface = theme === 'dark' ? '#182046' : '#ffffff';
            out.push({ theme, hex, inkOnCard: +contrastRatio(ink, surface).toFixed(2), btnText: +contrastRatio(on, hex).toFixed(2) });
          }
        }
        applyAccentColor(''); applyTheme('light');
        return out;
      });
      const worstInk = Math.min(...results.map(r => r.inkOnCard));
      const worstBtn = results.reduce((a, r) => r.btnText < a.btnText ? r : a);
      check(worstInk >= 4.5, 'accent used as text stays >= 4.5:1 on cards', worstInk);
      check(worstBtn.btnText >= 3, 'button text on a custom accent stays >= 3:1 (large/bold text)', worstBtn);
      console.log('  info worst button-text contrast: ' + JSON.stringify(worstBtn));
      await page.click('#settings-btn');
      await page.$eval('#accent-color', el => { el.value = '#00aa55'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      check((await L.ls(page, 'sat-app:settings')).accentColor === '#00aa55', 'accent saved');
      await page.reload(); await L.waitReady(page);
      check(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()) === '#00aa55', 'accent applied after reload');
      await page.click('#settings-btn'); await page.click('#accent-reset');
      check(await page.evaluate(() => document.documentElement.style.getPropertyValue('--accent')) === '', 'reset restores the default accent');
      await ctx.close();
    }

    section('Advanced: import questions, manage, reset all data');
    {
      const { page, ctx, errors } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      await page.click('#settings-btn');
      await page.click('.db-advanced summary');
      await page.click('[data-go="screen-import"]');
      await page.fill('#import-text', 'Q: What is 2 + 2?\nA: 3\nB: 4\nC: 5\nD: 6\nAnswer: B\nSection: math\nTopic: arithmetic\nDifficulty: 1\nExplain: 2 + 2 = 4.\n---\nQ: broken block\nA: only one');
      await page.click('#import-parse-btn');
      check((await L.text(page, '#import-preview')).includes('Skipped blocks'), 'parse reports the broken block');
      const before = await page.evaluate(() => allQuestions.length);
      await page.click('#import-confirm-btn');
      check(await page.evaluate(() => allQuestions.length) === before + 1, 'imported question added to the bank');
      check(await page.locator('#app-toast.show').isVisible(), 'import confirmation is an in-app message');
      await page.click('.tab-btn[data-tab="manage"]');
      await page.fill('#manage-search', 'What is 2 + 2');
      await page.click('.delete-q-btn');
      await page.click('#confirm-ok'); await page.waitForTimeout(250);
      check(await page.evaluate(() => allQuestions.length) === before, 'imported question deleted (in-app confirm)');
      // reset everything
      await page.evaluate(() => { startQuestionSet(allQuestions.slice(0, 2)); currentSession.answers = currentSession.questions.map(q => q.answer); finishQuiz(); });
      await page.click('#settings-btn');
      await page.click('#reset-app');
      check(await page.locator('#confirm-dialog[open]').isVisible(), 'reset asks first (in-app)');
      await Promise.all([page.waitForEvent('load'), page.click('#confirm-ok')]);
      await L.waitReady(page);
      check(await L.ls(page, 'sat-app:history') === null && await L.ls(page, 'sat-app:plan') === null, 'reset clears history and plan');
      check(await L.visible(page, '#screen-onboarding'), 'onboarding shows again after reset');
      check(!errors.some(e => e.startsWith('native dialog')), 'no native dialogs', errors);
      await ctx.close();
    }

    section('History: list, CSV export, delete a session');
    {
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN, context: { acceptDownloads: true } });
      await page.evaluate(() => {
        for (const [n, c] of [[5, 3], [4, 4]]) {
          startQuestionSet(allQuestions.filter(q => !isFreeResponse(q)).slice(n * 40, n * 40 + n));
          currentSession.questions.forEach((q, i) => { currentSession.answers[i] = i < c ? q.answer : ['A', 'B', 'C', 'D'].find(l => q.choices[l] && l !== q.answer); });
          finishQuiz();
        }
        while (screenStack.length > 1) screenStack.pop(); go('screen-home', false);
      });
      await page.click('[data-go="screen-history"]');
      check(await page.locator('.history-item').count() === 2, 'two sessions listed');
      check((await L.text(page, '#scoreboard-questions')) === '9' && (await L.text(page, '#scoreboard-accuracy')) === '78%', 'scoreboard 9 answered, 78%');
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#export-csv')]);
      const csv = fs.readFileSync(await dl.path(), 'utf8');
      const lines = csv.trim().split('\n');
      check(lines.length === 10 && lines[0].startsWith('"Session_ID","DateTime"'), 'CSV has header + 9 rows', lines.length);
      check(/"(Correct|Incorrect)"/.test(lines[1]) && lines.every(l => (l.match(/","/g) || []).length === 16), 'CSV rows have 17 quoted columns');
      // the newest session (4/4) is first; delete it
      await page.locator('.delete-history-btn').first().click();
      check(await page.locator('#confirm-dialog[open]').isVisible(), 'delete asks first (in-app)');
      await page.click('#confirm-ok'); await page.waitForTimeout(250);
      check(await page.locator('.history-item').count() === 1, 'session deleted from the list');
      check((await L.text(page, '#scoreboard-questions')) === '5', 'scoreboard updated after delete');
      check((await L.ls(page, 'sat-app:question-log')).length === 5, 'its log rows removed');
      await ctx.close();
    }

    section('Totals keep growing past 50 sessions');
    {
      const { page, ctx } = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      await page.evaluate(() => {
        for (let n = 0; n < 53; n++) {
          startQuestionSet(allQuestions.slice(n * 2, n * 2 + 2));
          currentSession.answers = currentSession.questions.map((q, i) => (i ? '999999' : q.answer));
          const now = Date.now; Date.now = () => now() + n * 1000;   // one id per session
          finishQuiz();
          Date.now = now;
        }
        while (screenStack.length > 1) screenStack.pop(); go('screen-home', false);
      });
      check((await L.ls(page, 'sat-app:history')).length === 50, 'history lists the newest 50');
      check((await L.text(page, '#stat-questions')) === '106', 'Home counts all 53 sessions', await L.text(page, '#stat-questions'));
      await page.click('[data-go="screen-history"]');
      check((await L.text(page, '#scoreboard-questions')) === '106' && (await L.text(page, '#scoreboard-accuracy')) === '50%', 'History counts all 53 sessions');
      await page.locator('.delete-history-btn').first().click();
      await page.click('#confirm-ok'); await page.waitForTimeout(250);
      check((await L.text(page, '#scoreboard-questions')) === '104', 'deleting a session takes off only its answers');
      await page.click('#clear-history');
      await page.click('#confirm-ok'); await page.waitForTimeout(250);
      check((await L.text(page, '#scoreboard-questions')) === '0', 'clearing history resets the totals');
      await ctx.close();
    }

    section('Backup file: save, restore on another device, bad files');
    {
      const finish = (page, from) => page.evaluate(n => {
        startQuestionSet(allQuestions.slice(n, n + 3));
        currentSession.answers = currentSession.questions.map(q => q.answer);
        finishQuiz();
        while (screenStack.length > 1) screenStack.pop(); go('screen-home', false);
      }, from);
      const a = await L.openApp(browser, { storage: { ...L.SKIPPED_PLAN, 'sat-app:auth': { token: 'secret-token', email: 'a@example.com' } }, context: { acceptDownloads: true } });
      await finish(a.page, 0);
      await a.page.evaluate(() => save(KEY.settings, { ...getSettings(), theme: 'dark' }));
      await a.page.click('#settings-btn');
      const [dl] = await Promise.all([a.page.waitForEvent('download'), a.page.click('#backup-save')]);
      const raw = fs.readFileSync(await dl.path(), 'utf8');
      check(/^contis-review-backup-\d{4}-\d\d-\d\d\.json$/.test(dl.suggestedFilename()) && !raw.includes('secret-token'), 'backup saved, without the login', dl.suggestedFilename());
      await a.ctx.close();

      const b = await L.openApp(browser, { storage: L.SKIPPED_PLAN });
      const { page, errors } = b;
      await finish(page, 10);
      await page.click('#settings-btn');
      const pick = body => page.setInputFiles('#backup-file', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(body) });
      const before = await page.evaluate(() => JSON.stringify(localStorage));
      for (const body of ['not json', '{}', '[]', JSON.stringify({ app: 'sat-prep', type: 'progress-backup', v: 1, keys: { other: '1', 'sat-app:auth': '{"token":"x"}' } })]) {
        await page.evaluate(() => { const t = document.getElementById('app-toast'); if (t) t.textContent = ''; });
        await pick(body);
        await page.waitForFunction(() => /isn't a Conti's Review backup/.test(document.getElementById('app-toast')?.textContent || ''), null, { timeout: 3000 });
      }
      check(await page.evaluate(() => JSON.stringify(localStorage)) === before, 'bad files are refused and change nothing');
      const evil = JSON.parse(raw);
      evil.keys['sat-app:history'] = evil.keys['sat-app:history'].replace('"score":3', '"score":"<img src=x onerror=window.__pwned=1>"');
      await pick(JSON.stringify(evil));
      check(/1 session and 3 answers/.test(await L.text(page, '#confirm-body')), 'restore says what is in the file', await L.text(page, '#confirm-body'));
      await page.click('#confirm-cancel'); await page.waitForTimeout(200);
      check(await page.evaluate(() => JSON.stringify(localStorage)) === before, 'Cancel changes nothing');
      const restore = async body => {
        await pick(body);
        await Promise.all([page.waitForEvent('load'), page.click('#confirm-ok')]);
        await L.waitReady(page);
      };
      await restore(raw);
      check(/Backup restored/.test(await L.text(page, '#app-toast')), 'says it was restored');
      check((await L.text(page, '#stat-questions')) === '6', 'both devices\' sessions are kept', await L.text(page, '#stat-questions'));
      check(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'settings restored');
      check(await L.ls(page, 'sat-app:auth') === null, 'no login restored');
      await page.click('#settings-btn');
      await restore(raw);
      check((await L.text(page, '#stat-questions')) === '6', 'restoring twice adds nothing twice');
      await page.evaluate(() => { save(KEY.history, []); save(KEY.questionLog, []); });
      await page.click('#settings-btn');
      await restore(JSON.stringify(evil));
      await page.click('[data-go="screen-history"]');
      await page.waitForTimeout(300);
      check(await page.locator('#history-list img').count() === 0 && !(await page.evaluate(() => window.__pwned)), 'markup in a file never reaches the page');
      check(!errors.length, 'no errors', errors);
      await b.ctx.close();
    }
  } finally {
    await browser.close();
    L.done();
  }
})();
