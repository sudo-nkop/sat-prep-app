// Cheatsheets: the list, the loader and each sheet's header.
// A sheet's body is an HTML fragment in www/cheatsheets/<id>.html (format: docs/CHEATSHEETS.md).
// `share` is the College Board's published range of scored questions for the domain, out of the section's
// scored questions (each module also has 2 unscored ones):
// https://satsuite.collegeboard.org/media/pdf/digital-sat-test-spec-overview.pdf
const CHEATSHEETS = [
  { id: 'algebra',      group: 'Math', title: 'Algebra', desc: 'Lines, systems and inequalities, and what each one looks like on a graph.', share: [13, 15, 40] },
  { id: 'advanced-math', group: 'Math', title: 'Advanced Math', desc: 'Parabolas, exponents, exponential growth and moving graphs around.', share: [13, 15, 40] },
  { id: 'data',         group: 'Math', title: 'Data and Problem Solving', desc: 'Percents, rates, averages, spread, scatterplots, probability and surveys.', share: [5, 7, 40] },
  { id: 'geometry',     group: 'Math', title: 'Geometry and Trig', desc: 'Angles, triangles, circles and solids, with what the test gives you marked.', share: [5, 7, 40] },
  { id: 'desmos',       group: 'Math', title: 'Desmos Moves', desc: 'What to type in the built-in calculator, and when algebra is faster.' },
  { id: 'conventions',  group: 'Reading and Writing', title: 'Punctuation and Grammar', desc: 'Joining sentences, commas, agreement, verbs, modifiers and apostrophes.', share: [11, 15, 50] },
  { id: 'expression',   group: 'Reading and Writing', title: 'Transitions and Notes', desc: 'Pick the linking word from the logic, and use only the notes the goal needs.', share: [8, 12, 50] },
  { id: 'information',  group: 'Reading and Writing', title: 'Ideas and Evidence', desc: 'Main ideas, proof from the text, charts, and finishing an argument.', share: [12, 14, 50] },
  { id: 'craft',        group: 'Reading and Writing', title: 'Words and Structure', desc: 'Words in context, why a sentence is there, and paired texts.', share: [13, 15, 50] },
  { id: 'testday',      group: 'The test', title: 'Test Day', desc: 'Format, pacing, the two modules, what to pack and what to do when stuck.' },
];

const _sheetHtml = new Map(); // id -> fragment, so reopening a sheet is instant
let _openSheet = null;        // a slow load must not replace a sheet opened after it

// One bubble per scored question in the section; the filled ones are this domain's share.
function sheetShare(c) {
  if (!c.share) return '';
  const [lo, hi, of] = c.share;
  const bubbles = Array.from({ length: of }, (_, i) => `<i${i < lo ? ' class="on"' : i < hi ? ' class="maybe"' : ''}></i>`).join('');
  return `<div class="cs-share"><div class="cs-bubbles" aria-hidden="true">${bubbles}</div>
    <p><strong>${lo} to ${hi}</strong> of the ${of} scored ${c.group} questions</p></div>`;
}

function renderCheatsheets() {
  const listEl = document.getElementById('cheatsheet-list');
  const contentEl = document.getElementById('cheatsheet-content');
  _openSheet = null;
  contentEl.hidden = true;
  listEl.hidden = false;
  listEl.innerHTML = [...new Set(CHEATSHEETS.map(c => c.group))].map(group => `
    <h3>${group}</h3>
    <div class="cheat-group">${CHEATSHEETS.filter(c => c.group === group).map(c => `
      <button class="cheat-card" data-id="${c.id}">
        <strong>${c.title}</strong>
        <small>${c.desc}</small>
      </button>`).join('')}
    </div>`).join('');
  listEl.querySelectorAll('.cheat-card').forEach(b => { b.onclick = () => openCheatsheet(b.dataset.id); });
}

async function openCheatsheet(id) {
  const c = CHEATSHEETS.find(x => x.id === id);
  if (!c) return;
  const content = document.getElementById('cheatsheet-content');
  _openSheet = id;
  document.getElementById('cheatsheet-list').hidden = true;
  content.hidden = false;
  content.innerHTML = '<p class="cs-status" role="status">Loading…</p>';
  window.scrollTo(0, 0);
  let body = _sheetHtml.get(id);
  if (!body) {
    try {
      const res = await fetch(`cheatsheets/${id}.html`);
      if (!res.ok) throw new Error(res.status);
      body = await res.text();
      _sheetHtml.set(id, body);
    } catch {
      if (_openSheet !== id) return;
      content.innerHTML = '<p class="cs-status">This sheet didn’t load. Check your connection and try again.</p><button class="btn">Try again</button>';
      content.querySelector('button').onclick = () => openCheatsheet(id);
      return;
    }
    if (_openSheet !== id) return;
  }
  content.innerHTML = `<header class="cs-head"><h1>${c.title}</h1>${sheetShare(c)}<nav class="cs-jump" aria-label="On this sheet"></nav></header><div class="cs-body">${body}</div>`;
  // Built from the sections, so the links can't drift from the sheet. Buttons, not #links: the
  // app's back handling owns the URL history.
  const nav = content.querySelector('.cs-jump');
  content.querySelectorAll('.cs-body > section').forEach(sec => {
    const b = document.createElement('button');
    b.textContent = sec.dataset.short || sec.querySelector('h2').textContent;
    b.onclick = () => {
      const h = sec.querySelector('h2');
      h.tabIndex = -1;
      sec.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      h.focus({ preventScroll: true });
    };
    nav.append(b);
  });
  renderMath(content);
}
