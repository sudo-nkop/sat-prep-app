// Backup file: saves this device's progress to one JSON file and restores it (Settings > Backup).
// Restoring merges with the same rules as account sync (mergeProgress in js/account.js): sessions,
// answers and imported questions are added to what is here, and the newer copy of the plan and
// settings wins. It never deletes anything, so it is safe on a signed-in account too.
'use strict';
(function () {
  const STAMPS = 'sat-app:sync-stamps';
  // The login, unsent reports and sync bookkeeping belong to the device, not to the backup.
  const inBackup = k => k.startsWith('sat-app:') && k !== 'sat-app:auth' && k !== 'sat-app:report-queue' && !k.startsWith('sat-app:sync-');

  function collect() {
    const keys = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (inBackup(k)) keys[k] = localStorage.getItem(k);
    }
    // A key missing here has no stamp, so a reset on this device doesn't outrank the file.
    const all = load(STAMPS, {}), stamps = {};
    Object.keys(keys).forEach(k => { stamps[k] = Number(all[k]) || 1; });
    return { keys, stamps };
  }

  function saveBackup() {
    const data = { app: 'sat-prep', type: 'progress-backup', v: 1, savedAt: new Date().toISOString(), ...collect() };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `contis-review-backup-${localDay(0)}.json` });
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }

  // File text -> { savedAt, keys, stamps }, or null if it isn't a Conti's Review backup. Some screens put
  // stored values straight into HTML, so markup characters are dropped from everything except
  // imported questions, which cleanImported() in app.js checks and the screens escape.
  function readBackup(text) {
    let d;
    try { d = JSON.parse(text); } catch { return null; }
    if (!d || d.app !== 'sat-prep' || d.type !== 'progress-backup' || d.v !== 1 || !d.keys || typeof d.keys !== 'object') return null;
    const keys = {}, stamps = {};
    for (const [k, raw] of Object.entries(d.keys)) {
      if (!inBackup(k) || typeof raw !== 'string') continue;
      let v;
      try { v = JSON.parse(raw, k === KEY.imported ? undefined : (_, x) => (typeof x === 'string' ? x.replace(/[<>"'&]/g, '') : x)); } catch { continue; }
      if (v == null) continue;
      keys[k] = JSON.stringify(v);
      // A stamp from the future would beat every later change.
      stamps[k] = Math.min(Date.now(), Number((d.stamps || {})[k]) || 1);
    }
    return Object.keys(keys).length ? { savedAt: Date.parse(d.savedAt) || null, keys, stamps } : null;
  }

  // Adds the backup to what is stored. If it doesn't fit, puts everything back and returns false.
  function applyBackup(file) {
    const local = collect();
    const { keys } = Daybreak.mergeProgress(local, file, {}).data;
    const changed = Object.keys(keys).filter(k => keys[k] !== local.keys[k]);
    try {
      changed.forEach(k => localStorage.setItem(k, keys[k]));   // stamped as edits made now, so they sync
      return true;
    } catch {
      changed.forEach(k => localStorage.removeItem(k));
      changed.forEach(k => { if (k in local.keys) localStorage.setItem(k, local.keys[k]); });
      return false;
    }
  }

  async function restoreFrom(f) {
    let file = null;
    try { file = readBackup(await f.text()); } catch { /* unreadable: same message */ }
    if (!file) { notify('That isn\'t a Conti\'s Review backup file. Pick the .json file you saved from this page.', 7000); return; }
    if (window.__storageBlocked) { notify('This browser is blocking storage, so a backup can\'t be restored here.', 7000); return; }
    const count = k => { const v = JSON.parse(file.keys[k] || '[]'); return Array.isArray(v) ? v.length : 0; };
    const n = count(KEY.history), a = count(KEY.questionLog);
    const ok = await askConfirm({
      title: 'Restore this backup?',
      body: `${file.savedAt ? `Saved ${new Date(file.savedAt).toLocaleDateString()}: ` : 'It has '}${n} session${n === 1 ? '' : 's'} and ${a} answer${a === 1 ? '' : 's'}. ` +
        'They are added to what\'s on this device. For your plan and settings, the newer copy is kept.',
      ok: 'Restore', cancel: 'Cancel',
    });
    if (!ok) return;
    if (!applyBackup(file)) { notify('This backup doesn\'t fit in this device\'s storage, so nothing was changed.', 8000); return; }
    try { sessionStorage.setItem('sat-prep:restored', '1'); } catch { /* only the message is lost */ }
    currentSession = null;
    fullSatState = null;
    location.reload();   // imported questions, theme and plan load at start-up
  }

  document.addEventListener('DOMContentLoaded', () => {
    const input = document.getElementById('backup-file');
    document.getElementById('backup-save').onclick = saveBackup;
    document.getElementById('backup-restore').onclick = () => input.click();
    input.onchange = () => {
      const f = input.files[0];
      input.value = '';   // so the same file can be picked again
      if (f) restoreFrom(f);
    };
    try {
      if (sessionStorage.getItem('sat-prep:restored')) { sessionStorage.removeItem('sat-prep:restored'); notify('Backup restored.'); }
    } catch { /* no message */ }
  });
})();
