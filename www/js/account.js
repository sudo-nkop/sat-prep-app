// v2 feature module: product (see docs/V2_ARCHITECTURE.md)
//   - #screen-about   "What you get" page
//   - #screen-account sign up / log in / sync / log out / delete
//   - #report-overlay in-app error reports, queued offline
//   - progress sync: every synced `sat-app:*` key, merged (never blindly overwritten)
'use strict';

(function () {
  const CFG = window.APP_CONFIG || {};
  const APP_NAME = CFG.appName || 'Conti\'s Review';
  const VERSION = CFG.version || '2.0.0';
  const TRADEMARK = 'SAT® is a trademark registered by the College Board, which is not affiliated with, and does not endorse, this product.';

  // Keys this module owns. Added to KEY so "Reset all data" clears them too
  // (that also logs out; the copy on the server is kept).
  const AK = {
    auth: 'sat-app:auth',                 // {token, email, createdAt, entitlements}; never synced. Without a token:
                                          // logged out, and the progress here belongs to that account
    reportQueue: 'sat-app:report-queue',  // unsent reports; never synced
    syncMeta: 'sat-app:sync-meta',        // {lastSyncedAt, serverUpdatedAt, dirty}
    syncStamps: 'sat-app:sync-stamps',    // {key: last local write, ms}; tombstones for removed keys
    syncBase: 'sat-app:sync-base',        // ids present after the last sync, for three-way merges
    ageGate: 'sat-app:sync-age-gate',     // time (ms) until which this device can't sign up; never synced
  };
  if (typeof KEY === 'object') Object.assign(KEY, AK);

  // Synced, but about the device rather than the student: kept when another account's progress replaces this one's.
  const DEVICE_KEYS = ['sat-app:settings', 'sat-app:lastOpen'];
  const isSyncedKey = k => typeof k === 'string' && k.startsWith('sat-app:') &&
    k !== AK.auth && k !== AK.reportQueue && !k.startsWith('sat-app:sync-');

  const REASONS = [
    ['wrong-answer', 'Wrong answer key'],
    ['typo', 'Typo'],
    ['unclear', 'Unclear question'],
    ['explanation', 'Explanation is wrong'],
    ['other', 'Something else'],
  ];

  // ---------------------------------------------------------------- storage

  const rawSet = Storage.prototype.setItem;
  const rawRemove = Storage.prototype.removeItem;
  const rawGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
  // Wrong-shape values (array vs object) count as missing, like load() in app.js.
  const readJSON = (k, fb) => {
    try {
      const v = JSON.parse(rawGet(k));
      if (v == null) return fb;
      if (Array.isArray(fb) && !Array.isArray(v)) return fb;
      if (fb && typeof fb === 'object' && !Array.isArray(fb) && (typeof v !== 'object' || Array.isArray(v))) return fb;
      return v;
    } catch { return fb; }
  };
  const writeJSON = (k, v) => { try { rawSet.call(localStorage, k, JSON.stringify(v)); return true; } catch { return false; } };

  let stamps = readJSON(AK.syncStamps, {});
  let meta = readJSON(AK.syncMeta, {});
  let applying = false;     // true while sync writes merged data (those writes aren't local edits)

  function touch(k) {
    if (applying) return;
    stamps = readJSON(AK.syncStamps, stamps);   // another tab may have written since
    stamps[k] = Date.now();
    writeJSON(AK.syncStamps, stamps);
    // Opening the app isn't work that could be lost.
    if (k !== 'sat-app:lastOpen' && !unsynced()) setMeta({ dirty: true });
  }
  const unsynced = () => !!readJSON(AK.syncMeta, meta).dirty;
  function setMeta(patch) {
    meta = { ...readJSON(AK.syncMeta, meta), ...patch };
    writeJSON(AK.syncMeta, meta);
  }
  // Record when each synced key was last written on this device, so settings and
  // the plan can be merged last-write-wins per key.
  Storage.prototype.setItem = function (k, v) {
    rawSet.call(this, k, v);
    if (this === window.localStorage && isSyncedKey(k)) touch(k);
  };
  Storage.prototype.removeItem = function (k) {
    rawRemove.call(this, k);
    if (this === window.localStorage && isSyncedKey(k)) touch(k);
  };
  // Data written before this module existed counts as very old.
  try {
    let changed = false;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (isSyncedKey(k) && !stamps[k]) { stamps[k] = 1; changed = true; }
    }
    if (changed) writeJSON(AK.syncStamps, stamps);
  } catch {}

  // Older versions kept the last account's base after a 401. If the current login has never
  // synced, the base isn't its own, and a merge would read everything missing as deleted.
  try {
    const a = readJSON(AK.auth, null);
    if (a && a.token && !a.createdAt && !(meta.lastSyncedAt > a.since)) rawRemove.call(localStorage, AK.syncBase);
  } catch {}

  const getAuth = () => readJSON(AK.auth, null);
  const signedIn = () => !!(getAuth() || {}).token;
  // Login, logout and new entitlements: js/paywall.js and the screens update without a reload.
  const authChanged = () => { if (typeof emit === 'function') emit('auth:changed', { auth: getAuth() }); };
  const paywallOn = () => !!(window.Paywall && Paywall.enabled());

  // ---------------------------------------------------------------- merge
  // Pure: merge(local, remote, base) -> { data, base }.
  //   local/remote: { keys: {k: rawString}, stamps: {k: ms} }
  //   base: { k: [group ids present after the last sync] }  (absent on a new device)
  // Union keys are merged item by item; an item present at the last sync but now
  // missing on one side was deleted there, so it stays deleted. Everything else is
  // last-write-wins per key using the stamps.

  const parse = (raw, fb) => { try { const v = JSON.parse(raw); return v ?? fb; } catch { return fb; } };
  const whenMs = w => (typeof w === 'number' ? w : Date.parse(w) || 0);
  const v1Row = r => (Array.isArray(r)
    ? { sid: r[0], t: Date.parse(r[1]) || r[0], mode: r[2], id: r[3], section: r[4], topic: r[5], difficulty: r[6],
        given: r[13], result: r[14], sec: r[15], total: r[16] }
    : r);

  const UNION = {
    'sat-app:history': {
      id: h => String(h.when), group: h => String(h.when),
      finish: arr => arr.sort((a, b) => whenMs(b.when) - whenMs(a.when)).slice(0, 50),
    },
    'sat-app:question-log': {
      prep: arr => arr.map(v1Row),
      id: r => r.sid + '|' + r.id, group: r => String(r.sid),
      finish: arr => {
        arr.sort((a, b) => (a.t - b.t) || (a.sid - b.sid));
        return arr.length > 20000 ? arr.slice(arr.length - 20000) : arr;
      },
    },
    'sat-app:full-tests': {
      id: t => String(t.id), group: t => String(t.id),
      finish: arr => arr.sort((a, b) => whenMs(b.when) - whenMs(a.when)).slice(0, 10),
    },
    'sat-app:seen': { id: String, group: String },
    'sat-app:mastered': { id: String, group: String },
    'sat-app:deleted': { id: String, group: String },
    'sat-app:imported': { id: q => String(q.id), group: q => String(q.id) },
  };
  const MAX_KEYS = new Set(['sat-app:lastOpen']);

  function mergeUnion(spec, localRaw, remoteRaw, baseGroups) {
    const prep = spec.prep || (a => a);
    const L = prep([].concat(parse(localRaw, []) || [])).filter(x => x != null);
    const R = prep([].concat(parse(remoteRaw, []) || [])).filter(x => x != null);
    const lg = new Set(L.map(spec.group)), rg = new Set(R.map(spec.group));
    const gone = new Set();
    (baseGroups || []).forEach(g => { if (!lg.has(g) || !rg.has(g)) gone.add(g); });
    const out = new Map();
    for (const it of R.concat(L)) {           // local wins for the same id
      if (!gone.has(spec.group(it))) out.set(spec.id(it), it);
    }
    let arr = [...out.values()];
    if (spec.finish) arr = spec.finish(arr);
    return arr;
  }

  function mergeProgress(local, remote, base) {
    local = local || { keys: {}, stamps: {} };
    remote = remote || { keys: {}, stamps: {} };
    const lk = local.keys || {}, rk = remote.keys || {};
    const ls = local.stamps || {}, rs = remote.stamps || {};
    const keys = {}, outStamps = {}, newBase = {};
    const all = new Set([...Object.keys(lk), ...Object.keys(rk), ...Object.keys(ls), ...Object.keys(rs)]);
    for (const k of all) {
      if (!isSyncedKey(k)) continue;
      const lt = ls[k] || 0, rt = rs[k] || 0;
      const lHas = k in lk, rHas = k in rk;
      outStamps[k] = Math.max(lt, rt);
      if (UNION[k]) {
        if (!lHas && !rHas) continue;
        const arr = mergeUnion(UNION[k], lHas ? lk[k] : '[]', rHas ? rk[k] : '[]', base && base[k]);
        keys[k] = JSON.stringify(arr);
        newBase[k] = [...new Set(arr.map(UNION[k].group))];
      } else if (MAX_KEYS.has(k)) {
        if (lHas || rHas) keys[k] = JSON.stringify(Math.max(Number(parse(lk[k], 0)) || 0, Number(parse(rk[k], 0)) || 0));
      } else {
        // last write wins; a tie goes to the account copy. Exception: skipping the
        // plan onboarding on a new device must not wipe a plan made on another one.
        let useLocal = lt > rt || (lt === rt && !rHas);
        if (k === 'sat-app:plan' && lHas && rHas) {
          const lSkip = !!(parse(lk[k], {}) || {}).skipped, rSkip = !!(parse(rk[k], {}) || {}).skipped;
          if (lSkip !== rSkip) useLocal = rSkip;
        }
        if (useLocal ? lHas : rHas) keys[k] = useLocal ? lk[k] : rk[k];
      }
    }
    return { data: { v: 1, keys, stamps: outStamps }, base: newBase };
  }

  function collectLocal() {
    const keys = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (isSyncedKey(k)) keys[k] = localStorage.getItem(k);
    }
    return { v: 1, keys, stamps: readJSON(AK.syncStamps, stamps) };
  }

  // Writes merged values without stamping them as local edits. Returns the changed keys and
  // the ones that didn't fit in storage.
  function applyMerged(data, localKeys) {
    const changed = [], failed = [];
    applying = true;
    try {
      for (const [k, v] of Object.entries(data.keys)) {
        if (localKeys[k] !== v) {
          try { rawSet.call(localStorage, k, v); changed.push(k); } catch (e) { failed.push(k); console.warn('[sync] could not store', k, e); }
        }
      }
      for (const k of Object.keys(localKeys)) {
        if (!(k in data.keys)) { rawRemove.call(localStorage, k); changed.push(k); }
      }
      stamps = { ...data.stamps };
      writeJSON(AK.syncStamps, stamps);
    } finally {
      applying = false;
    }
    return { changed, failed };
  }

  // Puts `keys` and `auth` in place of everything stored here except unsent reports. If that
  // doesn't fit, puts it all back and returns false.
  function replaceProgress(keys, auth) {
    const old = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith('sat-app:') && k !== AK.reportQueue) old[k] = localStorage.getItem(k);
    }
    const clear = o => Object.keys(o).forEach(k => { if (k !== AK.auth) rawRemove.call(localStorage, k); });
    const put = o => Object.entries(o).forEach(([k, v]) => rawSet.call(localStorage, k, v));
    try {
      clear(old);
      put(keys);
      rawRemove.call(localStorage, AK.auth);   // tells other tabs to start over (see 'storage' below)
      put({ [AK.auth]: JSON.stringify(auth) });
      return true;
    } catch {
      clear(keys);
      put(old);
      return false;
    }
  }

  // Drops what this tab holds in memory (an open test, imported questions) and loads what's stored.
  function startOver() {
    currentSession = null;
    fullSatState = null;
    location.reload();
  }

  // ---------------------------------------------------------------- API

  let apiState = 'unknown';        // 'up' | 'down' | 'unknown'
  let apiCheckedAt = 0;

  function apiUrl(path) {
    const base = String(CFG.apiBase || '').trim().replace(/\/+$/, '');
    return base ? base + path : path.replace(/^\//, '');   // relative: works under a sub-path too
  }

  async function api(method, path, body, opts = {}) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), opts.timeout || 12000) : null;
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const token = opts.auth === false ? null : opts.token || (getAuth() || {}).token;
    if (token) headers.Authorization = 'Bearer ' + token;
    try {
      const res = await fetch(apiUrl(path), {
        method, headers, cache: 'no-store', signal: ctrl ? ctrl.signal : undefined,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const ct = res.headers.get('content-type') || '';
      const data = ct.includes('application/json') ? await res.json().catch(() => null) : null;
      // A static host answers /api/* with an HTML page: that's "no server", not an API error.
      const noServer = !data;
      if (noServer) { apiState = 'down'; apiCheckedAt = Date.now(); }
      else { apiState = 'up'; apiCheckedAt = Date.now(); }
      if (res.status === 401 && token && token === (getAuth() || {}).token && !noServer) expireSession();
      return { ok: res.ok && !noServer, status: res.status, data, noServer };
    } catch (e) {
      apiState = 'down';
      apiCheckedAt = Date.now();
      return { ok: false, status: 0, data: null, offline: true };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function checkApi(force) {
    if (!force && apiState !== 'unknown' && Date.now() - apiCheckedAt < 60000) return apiState;
    const r = await api('GET', '/api/health', undefined, { auth: false, timeout: 6000 });
    apiState = r.ok && r.data && r.data.ok ? 'up' : 'down';
    return apiState;
  }

  let notice = '';   // one-off message shown on the account screen
  // Drops the login but remembers whose progress this is.
  function signOut({ email, createdAt }) { writeJSON(AK.auth, { email, createdAt }); }
  function expireSession() {
    const a = getAuth();
    signOut(a);
    setMeta({ dirty: true });   // the account may be gone, so its copy can't be counted on
    notice = 'You were logged out' + (a && a.email ? ' of ' + a.email : '') + '. Log in again to keep syncing.';
    lastEmail = a && a.email || lastEmail;
    renderAccountIfVisible();
    authChanged();
  }

  // A pass bought (or granted) after login reaches this device here: on open and on the Account page.
  async function refreshEntitlements() {
    if (!signedIn()) return false;
    const r = await api('GET', '/api/account');
    const a = getAuth();
    if (!r.ok || !r.data || !r.data.user || !a || !a.token) return false;
    const next = r.data.user.entitlements || {};
    if (JSON.stringify(next) === JSON.stringify(a.entitlements || {})) return false;
    writeJSON(AK.auth, { ...a, entitlements: next });
    authChanged();
    renderAccountIfVisible();
    return true;
  }

  // ---------------------------------------------------------------- sync

  let syncing = null;
  let lastSyncError = '';

  function syncNow(reason) {
    if (!signedIn()) return Promise.resolve({ ok: false, error: 'signed-out' });
    if (syncing) return syncing;
    syncing = doSync(reason).finally(() => { syncing = null; renderAccountIfVisible(); updateBadges(); });
    renderAccountIfVisible();
    return syncing;
  }

  // ---- upload packing: both backends cap a progress upload at 1.9 MB (D1 can't
  // store a value over 2 MB), so the blob is gzipped and, if it's still too big,
  // the oldest question-log sessions are left out of the *uploaded* copy only.
  const UPLOAD_LIMIT = 1800000;
  const LOG_KEY = 'sat-app:question-log';
  const canGzip = typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
  const byteLen = str => (typeof TextEncoder === 'function' ? new TextEncoder().encode(str).length : str.length * 3);

  async function gzipB64(str) {
    const stream = new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'));
    const buf = new Uint8Array(await new Response(stream).arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  async function gunzipB64(b64) {
    const bin = atob(b64);
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).text();
  }

  // Server copy -> { keys, stamps }. Accepts the gzip envelope and plain JSON.
  async function unpackRemote(d) {
    if (!d) return { keys: {}, stamps: {} };
    if (d.encoding === 'gzip+base64') {
      if (!canGzip) throw new Error('old-browser');
      return JSON.parse(await gunzipB64(d.gz));
    }
    if (d.encoding) throw new Error('unknown-encoding');
    return d;
  }

  // { keys, stamps } -> { payload, base }. `base` matches what was uploaded, so
  // sessions trimmed from the upload aren't later read as deletions.
  async function packForUpload(data, base) {
    let d = data, b = base;
    for (let round = 0; round < 10; round++) {
      const json = JSON.stringify(d);
      const payload = canGzip ? { v: 1, encoding: 'gzip+base64', gz: await gzipB64(json), rawBytes: byteLen(json) } : d;
      const size = canGzip ? payload.gz.length + 120 : byteLen(json);
      if (size <= UPLOAD_LIMIT) return { payload, base: b, trimmed: d !== data };
      const rows = parse(d.keys && d.keys[LOG_KEY], []);
      if (!Array.isArray(rows) || !rows.length) return { payload, base: b, trimmed: d !== data };   // server answers 413
      const drop = Math.max(Math.ceil(rows.length / 8), rows.length - Math.floor(rows.length * (UPLOAD_LIMIT / size) * 0.9));
      const gone = new Set(rows.slice(0, drop).map(r => String(r.sid)));   // oldest first; whole sessions
      const kept = rows.filter(r => !gone.has(String(r.sid)));
      d = { ...d, keys: { ...d.keys, [LOG_KEY]: JSON.stringify(kept) } };
      b = { ...b, [LOG_KEY]: [...new Set(kept.map(r => String(r.sid)))] };
    }
    return { payload: d, base: b, trimmed: true };
  }

  // The account's copy: the api() result plus `remote`.
  async function download(token) {
    const got = await api('GET', '/api/progress', undefined, { token });
    if (!got.ok) return got;
    try { return { ...got, remote: await unpackRemote(got.data.data) }; } catch (e) {
      return { ok: false, data: { error: e.message === 'old-browser'
        ? 'This browser is too old to read your synced progress. Update it, or use another browser, then sync again.'
        : 'Your synced progress couldn\'t be read. Your progress on this device is safe.' } };
    }
  }

  async function doSync() {
    const token = getAuth().token;
    // Someone logged out or in (maybe in another tab): what's stored here is no longer this sync's business.
    const stale = () => (getAuth() || {}).token !== token;
    for (let attempt = 0; attempt < 3; attempt++) {
      // Read before the download: a base another tab saves later can hold items this download lacks.
      const base = readJSON(AK.syncBase, {});
      const got = await download();
      if (stale()) return { ok: false, error: 'signed-out' };
      if (!got.ok) return fail(got);
      // No awaits from here to applyMerged: the merge sees the latest local state.
      const local = collectLocal();
      const merged = mergeProgress(local, got.remote, base);
      const { changed, failed } = applyMerged(merged.data, local.keys);
      if (changed.length) refreshAfterSync(changed);
      const packed = await packForUpload(merged.data, merged.base);
      if (stale()) return { ok: false, error: 'signed-out' };
      const put = await api('PUT', '/api/progress', { data: packed.payload, baseUpdatedAt: got.data.updatedAt || 0 }, { timeout: 30000 });
      if (put.status === 409) continue;           // another device synced in between: merge again
      if (stale()) return { ok: false, error: 'signed-out' };
      if (!put.ok) return fail(put);
      // What didn't fit here keeps its old base, or the next sync would delete it from the account.
      failed.forEach(k => { packed.base[k] = base[k]; });
      writeJSON(AK.syncBase, packed.base);
      const now = readJSON(AK.syncStamps, {});   // written since the merge, in any tab?
      const dirty = Object.keys(now).some(k => now[k] !== merged.data.stamps[k] && now[k] !== local.stamps[k]);
      setMeta({ lastSyncedAt: Date.now(), serverUpdatedAt: put.data.updatedAt, dirty });
      lastSyncError = failed.length ? 'This device\'s storage is full, so some of your progress isn\'t on it. It\'s safe in your account.' : '';
      return { ok: !failed.length, changed };
    }
    lastSyncError = 'Another device kept syncing at the same moment. Tap Sync now again.';
    return { ok: false, error: lastSyncError };
  }

  function fail(r) {
    if (r.status === 401) lastSyncError = '';
    else if (r.offline || r.noServer) lastSyncError = 'The server can\'t be reached, so nothing synced. Your progress is safe on this device and syncs next time.';
    else if (r.status === 413) lastSyncError = 'Your progress is bigger than the server accepts. Clear old sessions in History, then sync again.';
    else lastSyncError = (r.data && r.data.error) || 'Sync failed with server error ' + r.status + '. Try again in a minute.';
    return { ok: false, error: lastSyncError };
  }

  function refreshAfterSync(changed) {
    try {
      if (changed.includes('sat-app:settings') && typeof applySettings === 'function') applySettings();
      const visible = typeof screenStack !== 'undefined' ? screenStack[screenStack.length - 1] : '';
      if (visible === 'screen-home' && typeof refreshHome === 'function') refreshHome();
      if (visible === 'screen-history' && typeof renderHistory === 'function') renderHistory();
      if (typeof emit === 'function') emit('sync:applied', { changed });
    } catch (e) { console.error('[sync] refresh', e); }
  }

  let syncTimer = null;
  function scheduleSync(delay) {
    if (!signedIn()) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => syncNow('auto'), delay);
  }

  // ---------------------------------------------------------------- reports

  const randomId = () => {
    const a = new Uint8Array(12);
    (window.crypto || {}).getRandomValues ? crypto.getRandomValues(a) : a.forEach((_, i) => { a[i] = Math.random() * 256; });
    return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
  };

  async function postReport(report) {
    const r = await api('POST', '/api/report', report, { timeout: 10000 });
    if (r.ok) return { sent: true };
    if (r.status >= 400 && r.status < 500 && r.status !== 429 && !r.noServer) {
      return { sent: false, rejected: true, error: (r.data && r.data.error) || 'The server rejected the report.' };
    }
    return { sent: false };
  }

  function queueReport(report) {
    const q = readJSON(AK.reportQueue, []);
    if (!q.some(x => x.clientId === report.clientId)) q.push(report);
    writeJSON(AK.reportQueue, q.slice(-50));
  }

  let flushing = false;
  async function flushReportQueue() {
    if (flushing) return;
    const q = readJSON(AK.reportQueue, []);
    if (!q.length) return;
    flushing = true;
    try {
      const left = [];
      for (let i = 0; i < q.length; i++) {
        const res = await postReport(q[i]);
        if (!res.sent && !res.rejected) { left.push(...q.slice(i)); break; }   // still offline: stop
      }
      writeJSON(AK.reportQueue, left);
    } finally {
      flushing = false;
      updateBadges();
    }
  }

  let reportCtx = null;
  let reportReturnFocus = null;
  function openReportSheet(question) {
    const q = question && question.id ? question : null;
    reportCtx = q ? { questionId: q.id, skill: q.topic || '', section: q.section || '', difficulty: q.difficulty || null } : null;
    reportReturnFocus = document.activeElement;
    const auth = getAuth();
    const el = document.getElementById('report-overlay');
    const where = q
      ? [q.topic ? esc(skillLabel(q.topic)) : '', q.section ? esc(sectionLabel(q.section)) : ''].filter(Boolean).join(', ')
      : '';
    const ctxLine = q
      ? `<p class="db-report-ctx">Question <strong translate="no">${esc(q.id)}</strong>${where ? ' in ' + where : ''}. Its ID is sent with your report.</p>`
      : '<p class="db-report-ctx">Tell us what went wrong with a question or with the app.</p>';
    const reasons = q ? REASONS : REASONS.concat([['app-bug', 'The app isn\'t working']]);
    el.innerHTML = `
      <div class="db-sheet" role="dialog" aria-modal="true" aria-labelledby="db-report-title">
        <form class="db-report-form" novalidate>
          <div class="db-sheet-head">
            <h2 id="db-report-title">Report a problem</h2>
            <button type="button" class="db-sheet-close" data-report-close aria-label="Close report">✕</button>
          </div>
          ${ctxLine}
          <fieldset class="db-reasons">
            <legend>What's wrong?</legend>
            ${reasons.map(([v, label], i) => `
              <label class="db-reason"><input type="radio" name="reason" value="${v}" ${(!q && v === 'other') || (q && i === 0) ? 'checked' : ''}><span>${label}</span></label>`).join('')}
          </fieldset>
          <label class="field"><span>Details${q ? ' (optional)' : ''}</span>
            <textarea name="message" rows="4" maxlength="2000" autocomplete="off" aria-describedby="db-report-msg-err"
              placeholder="${q ? 'Example: the key says B, but C is right because…' : 'What happened, and what did you expect…'}"></textarea>
            <span class="db-field-error" id="db-report-msg-err" hidden></span>
          </label>
          ${ageBlocked() ? '' : `<label class="field"><span>Your email (optional, if you want a reply)</span>
            <input name="email" type="email" autocomplete="email" spellcheck="false" autocapitalize="none" maxlength="254"
              aria-describedby="db-report-email-err" placeholder="name@example.com…" value="${esc(auth && auth.token ? auth.email : '')}">
            <span class="db-field-error" id="db-report-email-err" hidden></span>
          </label>`}
          <p class="db-form-error" role="alert" hidden></p>
          <div class="db-sheet-actions">
            <button type="button" class="btn" data-report-close>Cancel</button>
            <button type="submit" class="btn primary">Send report</button>
          </div>
        </form>
      </div>`;
    el.hidden = false;
    document.body.classList.add('db-sheet-open');
    const form = el.querySelector('form');
    el.querySelectorAll('[data-report-close]').forEach(b => { b.onclick = closeReportSheet; });
    el.onclick = e => { if (e.target === el) closeReportSheet(); };
    form.onsubmit = e => { e.preventDefault(); submitReport(form); };
    const first = form.querySelector('input[name=reason]:checked');
    if (first) first.focus();
  }

  function closeReportSheet() {
    const el = document.getElementById('report-overlay');
    el.hidden = true;
    el.innerHTML = '';
    document.body.classList.remove('db-sheet-open');
    if (reportReturnFocus && document.contains(reportReturnFocus)) reportReturnFocus.focus();
    reportReturnFocus = null;
  }

  // Show an error under its own field and move focus there.
  function fieldError(form, name, msg, focus = name) {
    const input = form.elements[name];
    const slot = input && input.parentElement.querySelector('.db-field-error');
    if (!slot) return;
    slot.textContent = msg || '';
    slot.hidden = !msg;
    input.setAttribute('aria-invalid', msg ? 'true' : 'false');
    if (msg) form.elements[focus].focus();
  }

  async function submitReport(form) {
    const err = form.querySelector('.db-form-error');
    const reason = (form.querySelector('input[name=reason]:checked') || {}).value;
    const message = form.message.value.trim();
    const email = form.email ? form.email.value.trim() : '';
    err.hidden = true;
    fieldError(form, 'message', '');
    if (form.email) fieldError(form, 'email', '');
    if (!reportCtx && !message) return fieldError(form, 'message', 'Describe the problem so we can find it.');
    if (email && !EMAIL_OK.test(email)) return fieldError(form, 'email', 'Enter an email like name@example.com, or leave it blank.');
    const report = {
      ...(reportCtx || {}), reason, message, email,
      clientId: randomId(), appVersion: VERSION, createdAt: new Date().toISOString(),
    };
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    btn.textContent = 'Sending…';
    const res = await postReport(report);
    if (res.rejected) {
      btn.disabled = false;
      btn.textContent = 'Send report';
      err.textContent = res.error;
      err.hidden = false;
      return;
    }
    if (!res.sent) queueReport(report);
    showReportThanks(res.sent);
    updateBadges();
  }

  function showReportThanks(sent) {
    const el = document.getElementById('report-overlay');
    const offline = navigator.onLine === false;
    el.innerHTML = `
      <div class="db-sheet db-sheet-thanks" role="dialog" aria-modal="true" aria-labelledby="db-thanks-title" aria-describedby="db-thanks-body">
        <div class="db-thanks-mark" aria-hidden="true">✓</div>
        <h2 id="db-thanks-title">Thanks, we got it.</h2>
        <p class="muted" id="db-thanks-body">${sent
          ? 'Your report is in. Confirmed mistakes are fixed in the next update.'
          : offline
            ? 'You\'re offline, so the report is saved on this device. It sends by itself when you reconnect.'
            : 'The server can\'t be reached right now, so the report is saved on this device. It sends by itself once the server is back.'}</p>
        <button type="button" class="btn primary big" data-report-close>Done</button>
      </div>`;
    el.querySelector('[data-report-close]').onclick = closeReportSheet;
    el.querySelector('[data-report-close]').focus();
  }

  // ---------------------------------------------------------------- account screen

  const EMAIL_OK = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
  let accountMode = 'signup';      // 'signup' | 'login' | 'forgot' | 'reset'
  let resetToken = '';             // from an emailed link, #reset=<token>; kept in memory only
  let lastEmail = '';
  let busy = false;

  // ---- age check at sign-up. Under-13s can't have an account, and a refused device can't try another date for
  // a day. The question is neutral on purpose (no age is mentioned): see the FTC's COPPA FAQ, H.3.
  const MIN_AGE = 13;
  const AGE_GATE_MS = 24 * 3600 * 1000;
  const ageBlocked = () => Number(readJSON(AK.ageGate, 0)) > Date.now();
  // The birthday month itself counts as under age, because the day isn't asked. The server does the same.
  function oldEnough(year, month) {
    const d = new Date();
    return (d.getFullYear() - year) * 12 + d.getMonth() + 1 - month > MIN_AGE * 12;
  }
  function blockAge() {
    writeJSON(AK.ageGate, Date.now() + AGE_GATE_MS);
    lastEmail = '';
    document.querySelectorAll('.db-auth-form input, .db-auth-form select').forEach(i => { i.value = ''; });
    renderAccount();
  }
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const legalLink = (page, text) => `<a href="${page}.html" target="_blank" rel="noopener">${text}</a>`;
  const legalLinks = () => `<p class="muted small db-legal-links">${legalLink('privacy', 'Privacy')} ${legalLink('terms', 'Terms')} ${legalLink('refunds', 'Refunds')}</p>`;

  function renderAccountIfVisible() {
    const el = document.getElementById('screen-account');
    if (el && !el.hidden) renderAccount();
  }

  function fmtAgo(ms) {
    if (!ms) return 'never';
    const s = Math.round((Date.now() - ms) / 1000);
    if (s < 45) return 'just now';
    const rtf = typeof Intl !== 'undefined' && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }) : null;
    if (rtf && s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
    if (rtf && s < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
    return 'on ' + new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(ms);
  }

  function syncHeadline() {
    if (syncing) return 'Syncing…';
    if (!meta.lastSyncedAt) return 'Not synced yet';
    return 'Synced ' + fmtAgo(meta.lastSyncedAt);
  }

  function renderAccount() {
    const el = document.getElementById('screen-account');
    if (!el) return;
    // Re-renders happen in the background (API check, sync finishing): keep what was typed,
    // the open "Delete account" panel and the focused field.
    const kept = {};
    el.querySelectorAll('input[name], select[name]').forEach(i => { if (i.value) kept[i.closest('form')?.className + '|' + i.name] = i.value; });
    const dangerOpen = !!el.querySelector('details.db-danger[open]');
    const focused = document.activeElement && el.contains(document.activeElement) && document.activeElement.name
      ? document.activeElement.closest('form')?.className + '|' + document.activeElement.name : null;
    const auth = getAuth();
    const queued = readJSON(AK.reportQueue, []).length;
    const noticeHtml = notice ? `<p class="db-notice" role="status">${esc(notice)}</p>` : '';
    const offline = navigator.onLine === false;
    const serverDown = `
      <div class="db-card db-offline-card">
        <h3>${offline ? 'You\'re offline' : 'Sync needs the ' + esc(APP_NAME) + ' server'}</h3>
        <p class="muted">${offline
          ? 'Your progress is saved on this device and syncs when you reconnect. Practice and tests work as usual.'
          : 'This copy of ' + esc(APP_NAME) + ' can\'t reach its sync server, so your progress stays on this device for now. Practice, tests and everything else work as usual.'}</p>
        <button class="btn" data-acct="retry">Check again</button>
      </div>`;

    if (accountMode === 'reset') {
      el.innerHTML = `
        <h2>Choose a new password</h2>
        ${noticeHtml}
        <p class="muted">This logs you out on every device. Your progress is kept.</p>
        <form class="db-card db-auth-form db-reset-form" novalidate>
          <label class="field"><span>New password (at least 8 characters)</span>
            <input name="password" type="password" autocomplete="new-password" minlength="8" required aria-describedby="db-reset-pw-err">
            <span class="db-field-error" id="db-reset-pw-err" hidden></span>
          </label>
          <p class="db-form-error" role="alert" hidden></p>
          <button type="submit" class="btn primary big">Save new password</button>
        </form>
        <button type="button" class="btn-link" data-acct="mode-forgot">Ask for a new link</button>`;
    } else if (auth && auth.token) {
      el.innerHTML = `
        <h2>Account</h2>
        ${noticeHtml}
        <div class="db-card db-sync-card">
          <p class="db-label">Signed in as</p>
          <p class="db-email" translate="no">${esc(auth.email)}</p>
          ${paywallOn() ? '' : `<p class="muted small">${esc(APP_NAME)} is free. Every feature is included.</p>`}
        </div>
        ${paywallOn() ? `<div class="db-card">${Paywall.statusHtml('account')}</div>` : ''}
        <div class="db-card db-sync-card">
          <div class="db-sync-row">
            <p class="db-sync-status ${syncing ? 'is-busy' : ''}" id="db-sync-status" role="status" aria-live="polite">${syncHeadline()}</p>
            <button class="btn primary" data-acct="sync" ${syncing ? 'disabled' : ''}>Sync now</button>
          </div>
          ${lastSyncError ? `<p class="db-form-error" role="alert">${esc(lastSyncError)}</p>` : ''}
          ${meta.dirty && !syncing && !lastSyncError ? '<p class="muted small">This device has changes that haven\'t synced yet.</p>' : ''}
          <p class="muted small">Your history, answers, plan and settings sync after each session and when you open the app. If you practice on two devices, both sets of work are kept.</p>
          ${queued ? `<p class="muted small">${queued} error ${queued > 1 ? 'reports are' : 'report is'} waiting to send.</p>` : ''}
        </div>
        ${apiState === 'down' ? serverDown : ''}
        <div class="db-acct-actions">
          <button class="btn" data-acct="logout">Log out</button>
        </div>
        <details class="db-danger">
          <summary>Delete account</summary>
          <form class="db-delete-form" novalidate>
            <p class="muted small">This deletes your account and the progress saved on the server. Progress on this device stays until you reset it in Settings.</p>
            <label class="field"><span>Password</span>
              <input name="password" type="password" autocomplete="current-password" required aria-describedby="db-del-err">
              <span class="db-field-error" id="db-del-err" hidden></span>
            </label>
            <button type="submit" class="btn danger">Delete account</button>
          </form>
        </details>
        ${legalLinks()}`;
    } else if (apiState === 'down') {
      el.innerHTML = `<h2>Account</h2>${noticeHtml}${serverDown}
        <p class="muted small">When the server is reachable, an account keeps a copy of your progress, so a new phone or a cleared browser doesn't lose it.</p>${legalLinks()}`;
    } else if (accountMode === 'forgot') {
      el.innerHTML = `
        <h2>Reset your password</h2>
        ${noticeHtml}
        <p class="muted">Enter your account's email and we'll send you a link to choose a new password.</p>
        <form class="db-card db-auth-form db-forgot-form" novalidate>
          <label class="field"><span>Email</span>
            <input name="email" type="email" autocomplete="email" spellcheck="false" autocapitalize="none" required
              aria-describedby="db-forgot-email-err" placeholder="name@example.com…" value="${esc(lastEmail || (auth && auth.email) || '')}">
            <span class="db-field-error" id="db-forgot-email-err" hidden></span>
          </label>
          <p class="db-form-error" role="alert" hidden></p>
          <button type="submit" class="btn primary big">Send the link</button>
        </form>
        <button type="button" class="btn-link" data-acct="mode-login">Back to log in</button>`;
    } else {
      const signup = accountMode === 'signup';
      el.innerHTML = `
        <h2>${signup ? 'Create your account' : 'Log in'}</h2>
        ${noticeHtml}
        <p class="muted">${signup
          ? 'Save your progress to an account so a new phone or a cleared browser doesn\'t lose it. ' +
            (paywallOn() ? 'An account is free, and a Test-Date Pass you buy is saved to it.' : 'It\'s free, and you won\'t be asked for a card.')
          : 'Log in to bring back your saved progress. Anything you did here while logged out is kept and combined with it.' +
            (auth && auth.email ? ' If you use an account other than ' + esc(auth.email) + ', you\'re asked first.' : '')}</p>
        <div class="db-tabs" role="group" aria-label="Account options">
          <button type="button" class="db-tab ${signup ? 'active' : ''}" aria-pressed="${signup}" data-acct="mode-signup">Create account</button>
          <button type="button" class="db-tab ${signup ? '' : 'active'}" aria-pressed="${!signup}" data-acct="mode-login">Log in</button>
        </div>
        ${signup && ageBlocked() ? '<p class="db-notice" role="status">We can\'t create an account for you. You can keep practicing without one: your progress is saved on this device.</p>' : `
        <form class="db-card db-auth-form" novalidate>
          ${signup ? `<fieldset class="field db-birth" aria-describedby="db-auth-birth-err db-birth-why">
            <legend>Birth month and year</legend>
            <select name="birthMonth" autocomplete="bday-month" aria-label="Birth month"><option value="">Month</option>${MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join('')}</select>
            <input name="birthYear" inputmode="numeric" autocomplete="bday-year" maxlength="4" placeholder="Year" aria-label="Birth year">
            <span class="db-field-error" id="db-auth-birth-err" hidden></span>
            <span class="muted small" id="db-birth-why">We check this when you sign up and don't store it.</span>
          </fieldset>` : ''}
          <label class="field"><span>Email</span>
            <input name="email" type="email" autocomplete="email" spellcheck="false" autocapitalize="none" required
              aria-describedby="db-auth-email-err" placeholder="name@example.com…" value="${esc(lastEmail)}">
            <span class="db-field-error" id="db-auth-email-err" hidden></span>
          </label>
          <label class="field"><span>Password${signup ? ' (at least 8 characters)' : ''}</span>
            <input name="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" minlength="8" required
              aria-describedby="db-auth-pw-err">
            <span class="db-field-error" id="db-auth-pw-err" hidden></span>
          </label>
          <p class="db-form-error" role="alert" hidden></p>
          <button type="submit" class="btn primary big" ${busy ? 'disabled' : ''}>${busy ? (signup ? 'Creating account…' : 'Logging in…') : signup ? 'Create account' : 'Log in'}</button>
          ${signup ? `<p class="muted small db-fineprint">By creating an account you agree to the ${legalLink('terms', 'Terms')}. The ${legalLink('privacy', 'Privacy Policy')} says what we store and how to delete it.</p>` : ''}
        </form>`}
        ${signup ? '' : '<button type="button" class="btn-link" data-acct="mode-forgot">Forgot your password?</button>'}
        ${legalLinks()}`;
    }
    el.querySelectorAll('input[name], select[name]').forEach(i => {
      const k = i.closest('form')?.className + '|' + i.name;
      if (kept[k] != null) i.value = kept[k];
      if (k === focused) i.focus();
    });
    if (dangerOpen) el.querySelector('details.db-danger')?.setAttribute('open', '');
    wireAccount(el);
  }

  function wireAccount(el) {
    el.querySelectorAll('[data-acct]').forEach(b => {
      b.onclick = async () => {
        const a = b.dataset.acct;
        if (a.startsWith('mode-')) { resetToken = ''; accountMode = a.slice(5); notice = ''; renderAccount(); return; }
        if (a === 'retry') {
          b.disabled = true;
          b.textContent = 'Checking…';
          await checkApi(true);
          renderAccount();
          if (apiState === 'up') { flushReportQueue(); scheduleSync(0); }
          return;
        }
        if (a === 'sync') { notice = ''; await syncNow('manual'); return; }
        if (a === 'logout') return logout();
      };
    });
    const authForm = el.querySelector('.db-auth-form');
    const submit = { forgot: submitForgot, reset: submitReset }[accountMode] || submitAuth;
    if (authForm) authForm.onsubmit = e => { e.preventDefault(); submit(authForm); };
    const delForm = el.querySelector('.db-delete-form');
    if (delForm) delForm.onsubmit = e => { e.preventDefault(); deleteAccount(delForm); };
  }

  // The progress on this device belongs to `owner`, and someone is signing in with another email.
  // 'main': leave it out. true: add it to their account. false: cancel.
  function askWhoseProgress(owner, email, signup) {
    const without = signup ? 'create the account' : 'log in';
    return askConfirm({
      title: 'This device has another account\'s progress',
      body: unsynced()
        ? `It belongs to ${owner.email}, and some of it may not be saved anywhere else. If you ${without} without it, that part is lost. ` +
          `To keep it, add it to ${email} for good${owner.createdAt ? `, or cancel and log in as ${owner.email} to save it there` : ''}.`
        : `It belongs to ${owner.email} and was saved to that account. If you ${without} without it, it's removed from this device. If you add it, it's part of ${email} for good.`,
      main: signup ? 'Create account without it' : 'Log in without it',
      ok: 'Add it to my account', cancel: 'Cancel',
    });
  }

  // Before the owner's first sync: things removed here while logged out aren't deletions from the
  // account (someone else may have cleared this device), so the base forgets them and they come back.
  function forgetLocalDeletions() {
    const base = readJSON(AK.syncBase, {});
    for (const k of Object.keys(UNION)) {
      if (!base[k]) continue;
      const here = new Set(mergeUnion(UNION[k], rawGet(k), '[]').map(UNION[k].group));
      base[k] = base[k].filter(g => here.has(g));
    }
    writeJSON(AK.syncBase, base);
  }

  // Shows `r`'s error on the form and makes its button usable again.
  function formFailed(form, r, label) {
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = false;
    btn.textContent = label;
    const err = form.querySelector('.db-form-error');
    err.textContent = r.offline || r.noServer
      ? 'The server can\'t be reached. Check your connection and try again.'
      : (r.data && r.data.error) || 'Something went wrong on the server (error ' + r.status + '). Try again in a minute.';
    err.hidden = false;
  }

  async function submitForgot(form) {
    const email = form.email.value.trim();
    form.querySelector('.db-form-error').hidden = true;
    fieldError(form, 'email', '');
    if (!EMAIL_OK.test(email)) return fieldError(form, 'email', 'Enter an email like name@example.com.');
    lastEmail = email;
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    btn.textContent = 'Sending…';
    const r = await api('POST', '/api/password/forgot', { email }, { auth: false });
    form = document.querySelector('.db-forgot-form');
    if (!form) return;   // they went elsewhere
    const code = r.data && r.data.code;
    // Not set up on this server, or a server from before this existed.
    if (code === 'mail_off' || code === 'not_found') {
      r.data.error = 'We can\'t send reset emails right now. Tap Report a problem in Settings, include your account\'s email, and we\'ll reset it.';
    }
    if (!r.ok) return formFailed(form, r, 'Send the link');
    // The same words whether or not the account exists.
    notice = 'If ' + email + ' has an account, a link is on its way. It works for one hour. Check your spam folder too.';
    accountMode = 'login';
    renderAccount();
  }

  async function submitReset(form) {
    const password = form.password.value;
    form.querySelector('.db-form-error').hidden = true;
    fieldError(form, 'password', '');
    if (password.length < 8) return fieldError(form, 'password', 'Use at least 8 characters.');
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    const r = await api('POST', '/api/password/reset', { token: resetToken, password }, { auth: false });
    if (r.data && r.data.code === 'bad_token') {
      resetToken = '';
      accountMode = 'forgot';
      notice = r.data.error;
      return renderAccount();
    }
    form = document.querySelector('.db-reset-form') || form;
    if (!r.ok) return formFailed(form, r, 'Save new password');
    resetToken = '';
    form.password.value = '';
    accountMode = 'login';
    lastEmail = r.data.email;
    const a = getAuth();
    if (a && a.token && a.email === r.data.email) expireSession();   // the server just ended this login too
    notice = 'The password for ' + r.data.email + ' is changed. ' +
      (signedIn() ? 'You\'re still logged in here with another account.' : 'Log in with the new one.');
    renderAccount();
  }

  // An emailed link: #reset=<token>. The token leaves the address bar at once, so it isn't in the history.
  function openResetLink() {
    const m = /^#reset=([\w-]+)$/.exec(location.hash);
    if (!m) return false;
    history.replaceState(null, '', location.pathname + location.search);
    resetToken = m[1];
    accountMode = 'reset';
    go('screen-account');
    renderAccount();
    return true;
  }

  async function submitAuth(form) {
    let err = form.querySelector('.db-form-error');
    const email = form.email.value.trim();
    const password = form.password.value;
    const signup = accountMode === 'signup';
    lastEmail = email;
    err.hidden = true;
    fieldError(form, 'email', '');
    fieldError(form, 'password', '');
    let birth;
    if (signup) {
      fieldError(form, 'birthYear', '');
      const month = Number(form.birthMonth.value), year = Number(form.birthYear.value.trim());
      const now = new Date().getFullYear();
      if (!month) return fieldError(form, 'birthYear', 'Choose your birth month.', 'birthMonth');
      if (!Number.isInteger(year) || year < now - 119 || year > now) return fieldError(form, 'birthYear', 'Enter your birth year with four digits.');
      if (!oldEnough(year, month)) return blockAge();   // nothing was sent
      birth = year + '-' + String(month).padStart(2, '0');
    }
    if (!EMAIL_OK.test(email)) return fieldError(form, 'email', 'Enter an email like name@example.com.');
    if (signup && password.length < 8) return fieldError(form, 'password', 'Use at least 8 characters.');
    if (!password) return fieldError(form, 'password', 'Enter your password.');
    const owner = getAuth() || {};
    const other = !!owner.email && owner.email !== email.toLowerCase();
    const wasUnsynced = unsynced();
    const answer = other && await askWhoseProgress(owner, email, signup);
    if (other && !answer) return;
    form = document.querySelector('.db-auth-form') || form;   // re-rendered while the dialog was up
    err = form.querySelector('.db-form-error');
    const replace = answer === 'main';
    busy = true;
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    btn.textContent = signup ? 'Creating account…' : 'Logging in…';
    let r = await api('POST', signup ? '/api/signup' : '/api/login', { email, password, birth }, { auth: false });
    const { token, user } = r.data || {};
    let remote = null;
    if (r.ok && replace && !signup) {   // nothing here is replaced until the account's copy has arrived
      const got = await download(token);
      if (got.ok) remote = got.remote;
      else r = got;
    }
    busy = false;
    if (!r.ok) {
      if (r.offline || r.noServer) { renderAccount(); return; }
      if (r.data && r.data.code === 'email_taken') {
        accountMode = 'login';
        notice = 'There\'s already an account for ' + email + '. Log in instead.';
        renderAccount();
        const pw = document.querySelector('#screen-account input[name=password]');
        if (pw) pw.focus();
        return;
      }
      if (r.data && r.data.code === 'too_young') return blockAge();
      btn.disabled = false;
      btn.textContent = signup ? 'Create account' : 'Log in';
      const msg = (r.data && r.data.error) || 'Something went wrong on the server (error ' + r.status + '). Try again in a minute.';
      if (r.data && r.data.code === 'bad_email') return fieldError(form, 'email', msg);
      if (r.data && /password/.test(r.data.code || '')) return fieldError(form, 'password', msg);
      err.textContent = msg;
      err.hidden = false;
      return;
    }
    const now = getAuth() || {};
    if (now.token !== owner.token || now.email !== owner.email || (replace && unsynced() && !wasUnsynced)) {
      notice = 'The progress on this device just changed in another tab, so nothing was done here. Try again.';
      renderAccount();
      return;
    }
    const auth = { token, email: user.email, createdAt: user.createdAt, entitlements: user.entitlements, since: Date.now() };
    let stored;
    if (replace) {
      const local = collectLocal();
      const own = o => Object.fromEntries(Object.entries(o).filter(([k]) => DEVICE_KEYS.includes(k)));
      const { data } = mergeProgress({ keys: own(local.keys), stamps: own(local.stamps) }, remote);
      stored = replaceProgress({ ...data.keys, [AK.syncStamps]: JSON.stringify(data.stamps) }, auth);
      if (stored) { history.replaceState(null, '', '#account'); startOver(); return; }   // syncs on open
    } else {
      stored = writeJSON(AK.auth, auth);
    }
    if (!stored) {
      btn.disabled = false;
      btn.textContent = signup ? 'Create account' : 'Log in';
      err.textContent = 'This device\'s storage is full, so you can\'t be logged in here. Nothing on it has changed. Free up some space, then log in.';
      err.hidden = false;
      return;
    }
    if (owner.email === auth.email && owner.createdAt === auth.createdAt) forgetLocalDeletions();
    else rawRemove.call(localStorage, AK.syncBase);   // written for another account, or one deleted since
    if (other) {   // where both accounts have one (a plan, a test in progress), the account's own wins
      stamps = readJSON(AK.syncStamps, stamps);
      Object.keys(stamps).forEach(k => { if (!DEVICE_KEYS.includes(k)) stamps[k] = 1; });
      writeJSON(AK.syncStamps, stamps);
    }
    authChanged();
    notice = signup ? 'Account created. Saving this device\'s progress to it…' : 'Logged in. Bringing in your saved progress…';
    renderAccount();
    updateBadges();
    if (syncing) await syncing;   // one left over from the previous login
    const res = await syncNow('login');
    if (res.ok) notice = signup ? 'Account created, and this device\'s progress is saved to it.' : 'Logged in. Your progress is up to date.';
    renderAccountIfVisible();
  }

  async function logout() {
    if (!await askConfirm({ title: 'Log out?', body: 'Your progress stays on this device.', ok: 'Log out', cancel: 'Cancel' })) return;
    if (unsynced()) await syncNow('logout');
    await api('POST', '/api/logout', {});
    const a = getAuth() || {};
    lastEmail = a.email || lastEmail;
    signOut(a);
    setMeta({ lastSyncedAt: 0 });
    notice = 'Logged out. Your progress is still on this device.';
    accountMode = 'login';
    renderAccount();
    updateBadges();
    authChanged();
  }

  async function deleteAccount(form) {
    fieldError(form, 'password', '');
    if (!form.password.value) return fieldError(form, 'password', 'Enter your password to confirm.');
    if (!await askConfirm({ title: 'Delete your account?', body: 'This deletes your account and the progress saved on the server. It can\'t be undone.', ok: 'Delete account', cancel: 'Cancel' })) return;
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    btn.textContent = 'Deleting…';
    const r = await api('DELETE', '/api/account', { password: form.password.value });
    if (!r.ok) {
      btn.disabled = false;
      btn.textContent = 'Delete account';
      const msg = r.status === 403 ? 'That password is incorrect.' : (r.data && r.data.error) || 'The server can\'t be reached. Try again when you\'re online.';
      return fieldError(form, 'password', msg);
    }
    signOut({ email: getAuth().email });   // no createdAt: there is no account to go back to
    setMeta({ dirty: true });
    notice = 'Your account is deleted. Progress on this device is still here.';
    accountMode = 'signup';
    renderAccount();
    updateBadges();
    authChanged();
  }

  // ---------------------------------------------------------------- about page

  const INCLUDED = [
    ['questions', 'Original questions', '<span data-db-bank>6,600+</span> questions written for the Digital SAT, across every Reading and Writing and Math skill at three difficulty levels. Each wrong answer choice has its own explanation of the mistake that leads to it.'],
    ['test', 'Adaptive practice tests', 'Four timed modules in the real order. How you do on the first module of a section sets the difficulty of the second, as on the real test, and you finish with an estimated score range.'],
    ['target', 'Weak-topic reports', 'Conti\'s Review sorts every answer by skill and shows which skills cost you the most points. From there you can start a short drill on those skills.'],
    ['calendar', 'A countdown plan', 'Enter your test date and how much time you have each day. Each day gets a set of questions sized to the time you have left.'],
    ['cloud', 'Progress saved to your account', 'Your history, answers and plan are copied to your account, so a new phone or a cleared browser doesn\'t erase them. Practice on two devices and both sets of work are kept.'],
    ['offline', 'Works offline', 'After the first visit the whole question bank is stored on your device. You can practice with no signal, and it syncs once you\'re back online.'],
  ];
  // Free vs Test-Date Pass. js/paywall.js enforces this split when APP_CONFIG.paywall is true;
  // the numbers come from APP_CONFIG.freeLimits so the table and the limits can't disagree.
  const LIM = Object.assign({ questionsPerDay: 25, fullTests: 1, skills: 3 }, CFG.freeLimits || {});
  const TRIAL_HOURS = (() => { const m = Number((CFG.trial || {}).minutes ?? 120); return m % 60 ? m + ' minutes' : (m / 60) + ' hour' + (m === 60 ? '' : 's'); })();
  const PLAN_ROWS = [
    ['Practice questions with explanations', `${LIM.questionsPerDay} a day`, 'Unlimited'],
    ['Countdown plan to your test date', 'Included', 'Included'],
    ['Timed Reading and Writing and Math sections', `Included, counted in the ${LIM.questionsPerDay} a day`, 'Unlimited'],
    ['Full adaptive tests with a score range and mistake review', String(LIM.fullTests), 'Unlimited'],
    ['Weak-topic report and drills', `Your ${LIM.skills} weakest skills`, 'Every skill'],
    ['Progress saved to your account', 'Included', 'Included'],
    ['Offline use and cheatsheets', 'Included', 'Included'],
  ];
  function priceText() {
    if (window.Paywall) return Paywall.price();
    return { now: CFG.passPrice || null, line: CFG.passPrice ? 'Per test date' : 'Price to be announced' };
  }
  function faq() {
    const on = paywallOn();
    const p = priceText();
    const cost = !on
      ? 'Nothing. ' + APP_NAME + ' is free, and it never asks for card details.'
      : 'The free plan costs nothing. The Test-Date Pass is ' + (p.now ? p.now + (p.line && p.line !== 'Per test date' ? ' (' + p.line.toLowerCase() + ')' : ' per test date') : 'priced soon') +
        ': one payment that ends after your test day, with nothing to cancel. ' +
        (CFG.checkoutUrl ? 'You pay on the payment provider\'s page; ' + APP_NAME + ' never sees your card.' : 'Payments aren\'t open yet.');
    return [
      ['Are these real SAT questions?', 'No. Every question is original and written to match the format, skills and difficulty of the Digital SAT. ' + APP_NAME + ' isn\'t made by College Board and isn\'t connected to it.'],
      ['How accurate is the estimated score?', 'It\'s a rough range. It\'s based on how many questions you got right in each module and which second module you reached. Your real score can fall outside it, especially after only one practice test.'],
      ['What does it cost?', cost],
      on && ['Can I try everything first?',
        `Yes: for your first ${TRIAL_HOURS} of practice you can go past the free limits and pay later. After that the free plan keeps working (${LIM.questionsPerDay} questions a day, your plan and your ${LIM.skills} weakest skills), and the pass removes the limits.`],
      on && ['What does "valid until your test day" mean?', 'You enter the date of the SAT you\'re registered for, and the pass covers everything through the end of that day. It doesn\'t renew. If you sit the test again later, you\'d buy a pass for the new date.'],
      on && ['I got a new phone. Is my pass gone?', 'No. The pass is saved to your account. Log in on the new device and it comes back, along with your progress.'],
      ['Do I need an account?', 'No. Without one, your progress is stored only on this device. With one, a copy is kept on the ' + APP_NAME + ' server, so switching phones or clearing your browser doesn\'t lose it.' + (on ? ' To buy a pass you need an account, so it can follow you.' : '')],
      ['What do you store about me?', 'Your email address, a salted hash of your password, your practice progress' + (on ? ', your plan (free or pass)' : '') + ' and any error reports you send. You can delete your account and that data from the Account page.'],
      ['I found a mistake in a question.', 'Tap Report above the question. The report includes the question\'s ID, so you only need to say what\'s wrong. Add your email if you want a reply.'],
    ].filter(Boolean);
  }
  const ICONS = {
    questions: '<path d="M4 5h16v12H8l-4 4z"/><path d="M9.5 9.2a2.5 2.5 0 1 1 3.3 2.4c-.5.2-.8.6-.8 1.1v.3"/><circle cx="12" cy="15.6" r=".6" fill="currentColor"/>',
    test: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4M8 14h3"/>',
    cloud: '<path d="M7 18h10a4 4 0 0 0 .6-8 6 6 0 0 0-11.4 1.6A3.3 3.3 0 0 0 7 18z"/><path d="M12 15v-4m0 0-2 2m2-2 2 2"/>',
    offline: '<path d="M5 12.5a10 10 0 0 1 14 0M8 15.5a6 6 0 0 1 8 0"/><circle cx="12" cy="18.5" r="1" fill="currentColor"/>',
  };
  const icon = name => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

  function renderAbout() {
    const el = document.getElementById('screen-about');
    if (!el) return;
    const on = paywallOn();
    const p = priceText();
    const price = esc(p.now || 'Price to be announced');
    const cell = v => (v == null ? '<td class="db-no">Not included</td>' : `<td>${esc(v)}</td>`);
    el.innerHTML = `
      <div class="db-about">
        <header class="db-horizon">
          <svg class="db-about-mark" aria-hidden="true"><use href="#mark"/></svg>
          <h2>${esc(CFG.tagline || 'Practice for the SAT, one day at a time')}.</h2>
          <p class="db-lede">Original Digital SAT questions, and when you miss one you see why your answer was wrong. ${esc(APP_NAME)} also runs full adaptive practice tests and builds a daily plan up to your test date, on your phone and offline.</p>
          <div class="db-cta-row">
            <button class="btn primary" data-about="account">${signedIn() ? 'Open your account' : 'Create free account'}</button>
            <span class="muted">${on ? 'Free to start. No card needed.' : 'Free, and you won\'t be asked for a card.'}</span>
          </div>
        </header>

        <section class="db-section" aria-labelledby="db-included">
          <h3 id="db-included">${on ? 'What\'s included' : esc(APP_NAME) + ' is free'}</h3>
          ${on ? '' : '<p class="muted">All of this is in the app today.</p>'}
          <ul class="db-features">
            ${INCLUDED.map(([ic, t, d]) => `<li class="db-feature"><span class="db-feature-icon">${icon(ic)}</span><div><strong>${t}</strong><p>${d}</p></div></li>`).join('')}
          </ul>
        </section>

        ${!on ? '' : `<section class="db-section" aria-labelledby="db-plans">
          <h3 id="db-plans">Free and Test-Date Pass</h3>
          <p class="muted">Start free. Add the pass for the run-up to your test day: one payment, and it ends after your test, so there's nothing to cancel.</p>
          <div class="db-plan-cards">
            <div class="db-plan-card"><h4>Free</h4><p class="db-plan-price">$0</p><p>${LIM.questionsPerDay} questions a day with explanations, your countdown plan, ${LIM.fullTests === 1 ? 'one full practice test' : LIM.fullTests + ' full practice tests'} and drills for your ${LIM.skills} weakest skills.</p></div>
            <div class="db-plan-card is-pass"><h4>Test-Date Pass</h4><p class="db-plan-price">${price}</p>${p.now && p.line ? `<p class="db-plan-note">${esc(p.line)}</p>` : ''}<p>Everything, unlimited, until the end of your test day. One payment, no renewal.</p></div>
          </div>
          <div class="db-plans-wrap">
            <table class="db-plans">
              <thead><tr><th scope="col"><span class="sr-only">Feature</span></th>
                <th scope="col">Free<small>$0</small></th>
                <th scope="col" class="db-plan-pass">Test-Date Pass<small>${price}</small></th></tr></thead>
              <tbody>${PLAN_ROWS.map(([f, a, b]) => `<tr><th scope="row">${esc(f)}</th>${cell(a)}${cell(b).replace('<td', '<td class="db-plan-pass"').replace('class="db-plan-pass" class="db-no"', 'class="db-plan-pass db-no"')}</tr>`).join('')}</tbody>
            </table>
          </div>
          ${window.Paywall && !Paywall.hasPass() ? '<div class="db-cta-row db-plan-buy"><button class="btn primary" data-pw-open="info">Get the Test-Date Pass</button></div>' : ''}
          <p class="muted small">The Test-Date Pass is one payment for one test date. It stays active through the end of your test day and doesn't renew. For your first ${TRIAL_HOURS} of practice you can go past the free limits and pay later.</p>
        </section>`}

        <section class="db-section" aria-labelledby="db-faq">
          <h3 id="db-faq">Questions</h3>
          <div class="db-faq">
            ${faq().map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}
            ${CFG.supportEmail ? `<details><summary>How do I contact you?</summary><p>Email <a href="mailto:${esc(CFG.supportEmail)}">${esc(CFG.supportEmail)}</a>.</p></details>` : ''}
          </div>
        </section>

        ${legalLinks()}
        <p class="db-trademark">${TRADEMARK}</p>
      </div>`;
    el.querySelector('[data-about="account"]').onclick = () => go('screen-account');
    updateBankCount();
  }

  function updateBankCount() {
    const n = typeof allQuestions !== 'undefined' ? allQuestions.filter(q => !String(q.id || '').startsWith('imported-')).length : 0;
    if (!n) return;
    const text = n >= 1000 ? (Math.floor(n / 100) * 100).toLocaleString() + '+' : n.toLocaleString();   // matches landing.html: "6,600+"
    document.querySelectorAll('[data-db-bank]').forEach(s => { s.textContent = text; });
  }

  // ---------------------------------------------------------------- shell bits

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  const skillLabel = t => (typeof skillName === 'function' ? skillName(t) : t);
  const sectionLabel = s => (typeof sectionName === 'function' ? sectionName(s) : s);

  function updateBadges() {
    const auth = getAuth();
    const btn = document.getElementById('account-btn');
    if (btn) {
      btn.classList.toggle('db-signed-in', !!(auth && auth.token));
      btn.title = auth && auth.token ? 'Account: ' + auth.email : 'Account';
    }
    const status = document.getElementById('settings-account-status');
    if (status) {
      status.textContent = auth && auth.token
        ? `Signed in as ${auth.email}. ${meta.lastSyncedAt ? 'Synced ' + fmtAgo(meta.lastSyncedAt) : 'Not synced yet'}.`
        : 'Not signed in. Your progress is saved on this device only.';
    }
  }

  if (typeof registerScreen === 'function') {
    registerScreen('account', 'Account');
    registerScreen('about', 'What you get');
  }

  if (typeof on === 'function') {
    on('screen:shown', id => {
      if (id === 'screen-account') {
        renderAccount();
        checkApi().then(renderAccountIfVisible);
        refreshEntitlements();
      } else {
        if (id === 'screen-about') renderAbout();
        notice = '';
        if (id !== 'screen-account' && (accountMode === 'reset' || accountMode === 'forgot')) { resetToken = ''; accountMode = 'login'; }
      }
      if (id === 'screen-settings') updateBadges();
    });
    on('session:finished', () => scheduleSync(1500));
    on('questions:loaded', updateBankCount);
    on('auth:changed', () => { const el = document.getElementById('screen-about'); if (el && !el.hidden) renderAbout(); });
  }

  document.addEventListener('DOMContentLoaded', () => {
    const acct = document.getElementById('account-btn');
    if (acct) acct.onclick = () => go('screen-account');
    const rep = document.getElementById('settings-report-btn');
    if (rep) rep.onclick = () => openReportSheet(null);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !document.getElementById('report-overlay').hidden) closeReportSheet();
    });
    renderAbout();
    updateBadges();
    // Deep links from landing.html: index.html#account, #about
    setTimeout(openResetLink, 0);
    window.addEventListener('hashchange', openResetLink);
    const hash = location.hash.replace('#', '');
    if (hash === 'account' || hash === 'about') {
      setTimeout(() => { go('screen-' + hash); history.replaceState(null, '', location.pathname + location.search); }, 0);
    }
    // On open: send queued reports, then sync if signed in.
    setTimeout(async () => {
      if (readJSON(AK.reportQueue, []).length || signedIn()) {
        await checkApi(true);
        if (apiState === 'up') { flushReportQueue(); if (signedIn()) { refreshEntitlements(); syncNow('open'); } }
      }
    }, 1200);
  });

  window.addEventListener('online', () => {
    apiState = 'unknown';
    flushReportQueue();
    if (meta.dirty) scheduleSync(500);
  });
  // Only a reset, or a login that replaced the progress here, removes the auth key. This tab still
  // has the old progress in memory and would save it into the new account.
  window.addEventListener('storage', e => { if (e.key === AK.auth && e.newValue === null) startOver(); });
  window.addEventListener('offline', () => { apiState = 'down'; renderAccountIfVisible(); });
  // Catch changes made while the app sat open (e.g. many questions in endless mode).
  setInterval(() => {
    if (document.hidden) return;
    if (readJSON(AK.reportQueue, []).length) flushReportQueue();
    if (meta.dirty && signedIn()) syncNow('interval');
  }, 5 * 60 * 1000);

  // Public surface for app.js (quiz ⚑ Report) and other modules / tests.
  window.openReportSheet = openReportSheet;
  window.Daybreak = { packForUpload, unpackRemote, syncNow, mergeProgress, flushReportQueue, checkApi, openReportSheet, apiUrl, TRADEMARK, refreshEntitlements };
})();
