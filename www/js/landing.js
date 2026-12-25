// landing.html and the legal pages: fills in the price and the free limits from config.js, and swaps the
// "Conti's Review is free" wording for the paid-plan wording once APP_CONFIG.paywall is true.
// The HTML as written is the paywall-off version, so the page reads right without this script.
'use strict';
(function () {
  const C = window.APP_CONFIG || {};
  const on = C.paywall === true;
  const isYmd = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const pad = n => String(n).padStart(2, '0');
  const d = new Date();
  const today = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const launchOn = C.launchPrice && (!isYmd(C.launchUntil) || today <= C.launchUntil);
  const fmt = s => { const [y, m, dd] = s.split('-').map(Number); return new Date(y, m - 1, dd).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); };
  const now = launchOn ? String(C.launchPrice) : C.passPrice ? String(C.passPrice) : null;
  const note = !now ? '' : launchOn
    ? 'Founding price' + (isYmd(C.launchUntil) ? ' until ' + fmt(C.launchUntil) : '') + (C.passPrice ? ', then ' + C.passPrice : '')
    : 'Per test date';
  const lim = Object.assign({ questionsPerDay: 25, fullTests: 1, skills: 3 }, C.freeLimits || {});
  const mins = Number((C.trial || {}).minutes ?? 120);
  const trial = mins % 60 ? mins + ' minutes' : (mins / 60) + ' hour' + (mins === 60 ? '' : 's');

  document.querySelectorAll('[data-lp-on]').forEach(el => { el.hidden = !on; });
  document.querySelectorAll('[data-lp-off]').forEach(el => { el.hidden = on; });
  document.querySelectorAll('[data-lp-price]').forEach(el => { el.textContent = now || 'Price to be announced'; });
  document.querySelectorAll('[data-lp-price-inline]').forEach(el => { el.textContent = now ? now + (launchOn ? ' (' + note.toLowerCase() + ')' : ' per test date') : 'priced soon'; });
  document.querySelectorAll('[data-lp-price-note]').forEach(el => { el.textContent = note; el.hidden = !note; });
  document.querySelectorAll('[data-lp-limit]').forEach(el => { const v = lim[el.dataset.lpLimit]; if (v != null) el.textContent = v; });
  // Legal pages: who runs the app and how to reach them.
  document.querySelectorAll('[data-lp-operator]').forEach(el => { if (C.operator) el.textContent = C.operator + (C.operatorCountry ? ' (' + C.operatorCountry + ')' : ''); });
  document.querySelectorAll('[data-lp-contact]').forEach(el => {
    if (!C.supportEmail) return;
    const a = document.createElement('a');
    a.href = 'mailto:' + C.supportEmail;
    a.textContent = C.supportEmail;
    el.replaceChildren('email ', a);
  });
  document.querySelectorAll('[data-lp-full-tests]').forEach(el => { el.textContent = lim.fullTests === 1 ? 'one full practice test' : lim.fullTests + ' full practice tests'; });
  document.querySelectorAll('[data-lp-trial]').forEach(el => { el.textContent = trial; });
})();
