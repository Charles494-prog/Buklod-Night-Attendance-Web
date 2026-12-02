'use strict';

const $ = (id) => document.getElementById(id);
// fonts load in the background (media=print trick) so they never block the first paint
{ const f = $('fonts'); if (f) f.media = 'all'; }
const timeFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Manila' });
const CHECK_SVG = '<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="m7.5 12.5 3 3 6-6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

let guests = [];
let searchSeq = 0;
let debounce;
let refreshTimer;
let stamp = '';      // last change-stamp seen from the server (see /api/pulse)
let busy = 0;        // check-ins/undos in flight: don't swap the list under the user's thumb

function show(section) {
  for (const id of ['boot', 'login', 'app']) $(id).hidden = id !== section;
}

class AuthError extends Error {}

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, {
      ...opts,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    });
  } catch {
    throw new Error('No connection. Check the Wi-Fi or mobile data.');
  }
  let data = {};
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (res.status === 401 && path !== '/api/login') throw new AuthError(data.error || 'Please sign in.');
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

function toLogin() {
  clearTimeout(refreshTimer);
  clearTimeout(debounce); debounce = 0;
  searchSeq++; // a search still in flight must not redraw guests over the login screen
  stamp = '';
  guests = [];
  photos = [];
  $('list').replaceChildren();
  // signed out (logout or an expired session): camera off, every dialog closed, no guest data left on screen
  closeScanner();
  for (const id of ['viewer', 'confirm', 'del']) if ($(id).open) $(id).close();
  $('viewer-img').removeAttribute('src');
  $('photo-grid').replaceChildren();
  $('q').value = '';
  for (const id of ['status', 'photo-status', 'settings-status', 'scan-status']) $(id).textContent = '';
  show('login');
  $('pin').value = '';
  $('pin').focus();
}

function fmtTime(sqlUtc) {
  // SQLite datetime('now') is UTC "YYYY-MM-DD HH:MM:SS".
  const d = new Date(sqlUtc.replace(' ', 'T') + 'Z');
  return isNaN(d) ? '' : timeFmt.format(d);
}

function setTotals(t, newStamp) {
  if (newStamp) stamp = newStamp;
  if (!t) return;
  $('present-count').textContent = t.present;
  $('registered-count').textContent = t.registered;
  if (t.pictures !== undefined) $('pictures-count').textContent = t.pictures;
}

function setStatus(text, isError = false) {
  $('status').textContent = text;
  $('status').classList.toggle('is-error', isError);
}

// per-device setting: hide couples who are already checked in
let hidePresent = localStorage.getItem('bn_hidePresent') === '1';
function render() {
  const list = $('list');
  const shown = hidePresent ? guests.filter((g) => !g.present_at) : guests;
  list.replaceChildren(...shown.map(renderGuest));
  const hidden = guests.length - shown.length;
  $('hidden-note').hidden = !hidden;
  $('hidden-note').textContent = `${hidden} checked-in ${hidden === 1 ? 'couple is' : 'couples are'} hidden on this screen (Settings).`;
}

const TRASH_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';

const PIC_SVG = '<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="m4 18 5-5 4 4 3-3 4 4"/></svg>';
const TICK_SVG = '<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

function chip(cls, html) {
  const c = document.createElement('span');
  c.className = 'chip ' + cls;
  c.innerHTML = html;
  return c;
}

function initials(g) {
  const i = (s) => (String(s).trim()[0] || '').toUpperCase();
  return i(g.husband) + (isSolo(g) ? '' : i(g.wife));
}

function renderGuest(g) {
  const li = document.createElement('li');
  li.className = 'guest' + (g.present_at ? ' is-present' : '');

  // avatar: their picture, or a monogram
  if (!g.photo_url) li.classList.add('no-pic');

  const body = document.createElement('div');
  body.className = 'guest-body';
  const top = document.createElement('div');
  top.className = 'guest-top';
  const no = document.createElement('span');
  no.className = 'guest-no';
  no.textContent = rsvpNo(g.id);
  top.append(no);
  const name = document.createElement('div');
  name.className = 'guest-name';
  for (const n of nameLines(g)) {
    const span = document.createElement('span'); span.textContent = n;
    name.append(span);
  }
  const chips = document.createElement('div');
  chips.className = 'chips';
  chips.append(g.present_at
    ? chip('chip-ok', `${TICK_SVG}Checked in ${fmtTime(g.present_at)}`)
    : chip('chip-muted', 'Not checked in'));
  chips.append(g.photo_received
    ? chip('chip-ok', `${PIC_SVG}Picture received`)
    : chip('chip-warn', `${PIC_SVG}No picture yet`));
  body.append(top, name, chips);

  const actions = document.createElement('div');
  actions.className = 'guest-actions';
  if (g.present_at) {
    const undo = button('Undo', 'btn btn-ghost btn-main');
    undo.setAttribute('aria-label', `Undo check-in for ${coupleName(g, ' and ')}`);
    undo.addEventListener('click', () => confirmUndo(g));
    actions.append(undo);
  } else {
    const btn = button('Check in', 'btn btn-gold btn-main');
    btn.setAttribute('aria-label', `Check in ${coupleName(g, ' and ')}`);
    btn.addEventListener('click', () => mark(g, true, btn));
    actions.append(btn);
  }
  const row = document.createElement('div');
  row.className = 'guest-tools';
  const pic = button('', 'btn btn-icon btn-pic' + (g.photo_received ? ' on' : ''));
  pic.innerHTML = PIC_SVG;
  const uploaded = g.has_photo && !g.photo_received_at;
  pic.title = g.photo_received ? (uploaded ? 'Picture uploaded by the couple' : 'Picture received – tap to undo') : 'Mark picture as received';
  pic.setAttribute('aria-label', `${pic.title}: ${coupleName(g, ' and ')}`);
  pic.setAttribute('aria-pressed', String(g.photo_received));
  if (uploaded) pic.disabled = true;
  pic.addEventListener('click', () => setPicture(g, g.photo_received ? 'unreceived' : 'received', pic));
  const rm = button('', 'btn btn-icon btn-remove');
  rm.innerHTML = TRASH_SVG;
  rm.setAttribute('aria-label', `Remove the RSVP of ${coupleName(g, ' and ')}`);
  rm.title = 'Remove record';
  rm.addEventListener('click', () => confirmRemove(g));
  row.append(pic, rm);
  actions.append(row);
  if (g.photo_url) li.append(thumb(g));
  li.append(body, actions);
  return li;
}

async function setPicture(g, action, btn) {
  if (btn) btn.disabled = true;
  searchSeq++; // a background refresh already on its way would bring back the old state
  busy++;
  try {
    const data = await api('/api/picture', { method: 'POST', body: JSON.stringify({ id: g.id, action }) });
    Object.assign(g, data.guest);
    const cur = guests.find((x) => x.id === g.id);
    if (cur && cur !== g) Object.assign(cur, data.guest);
    setTotals(data.totals);
    setStatus(action === 'received' ? `Picture marked as received for ${coupleName(g)}.` : action === 'unreceived' ? `Picture mark removed for ${coupleName(g)}.` : '');
    render();
    return data;
  } catch (e) {
    if (btn) btn.disabled = false;
    if (e instanceof AuthError) return toLogin();
    setStatus(`Could not save: ${e.message}`, true);
  } finally { busy--; }
}

// solo guests (attending alone) have no wife: show just their name
function isSolo(g) {
  return Boolean(g.solo) || !String(g.wife ?? '').trim();
}
function nameLines(g) {
  return isSolo(g) ? [g.husband] : [`Mr. ${g.husband}`, `Mrs. ${g.wife}`];
}
function coupleName(g, joiner = ' & ') {
  return nameLines(g).join(joiner);
}
const rsvpNo = (id) => '#' + String(id).padStart(4, '0');

function thumb(g) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'thumb';
  b.setAttribute('aria-label', `View wedding photo of ${coupleName(g)}`);
  const img = document.createElement('img');
  img.loading = 'lazy';
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  img.alt = '';
  // small preview only; the full-quality picture loads when tapped
  img.src = g.thumb_url || g.photo_url;
  img.width = 56; img.height = 56;
  // no preview possible (e.g. HEIC): show a picture icon, tapping still opens the full photo
  img.addEventListener('error', () => { img.remove(); b.classList.add('thumb-icon'); b.innerHTML = PIC_SVG; });
  b.append(img);
  b.addEventListener('click', () => openViewer(g));
  return b;
}

function openViewer(g) {
  $('viewer-caption').textContent = coupleName(g);
  $('viewer-img').alt = `Wedding photo of ${coupleName(g)}`;
  $('viewer-img').src = g.photo_url;
  $('viewer').showModal();
}

// ---- Photos tab ----
let photos = [];
let downloading = false;

function safeName(s) {
  return String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'Guest';
}

function extFor(type, url) {
  const map = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'image/avif': 'avif' };
  if (map[type]) return map[type];
  const m = /\.([a-z0-9]{3,4})(?:$|\?)/i.exec(url);
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
}

async function downloadPhoto(p) {
  let res;
  try { res = await fetch(p.photo_url, { referrerPolicy: 'no-referrer' }); } catch { throw new Error('Could not reach the photo.'); }
  if (!res.ok) throw new Error('Photo not available.');
  const blob = await res.blob();
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = `${isSolo(p) ? safeName(p.husband) : `${safeName(p.husband)}-${safeName(p.wife)}`}.${extFor(blob.type, p.photo_url)}`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function setPhotoStatus(text, isError = false) {
  $('photo-status').textContent = text;
  $('photo-status').classList.toggle('is-error', isError);
}

function renderPhotos() {
  $('photo-count').textContent = photos.length;
  $('photo-noun').textContent = photos.length === 1 ? 'photo' : 'photos';
  $('download-all').disabled = downloading || photos.length === 0;
  $('photo-grid').replaceChildren(...photos.map((p) => {
    const li = document.createElement('li');
    li.className = 'photo';
    const cap = document.createElement('p');
    cap.className = 'photo-caption';
    cap.textContent = coupleName(p);
    const btn = button('Download', 'btn btn-ghost');
    btn.setAttribute('aria-label', `Download photo of ${coupleName(p)}`);
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Downloading…';
      try { await downloadPhoto(p); await afterSaved(p); }
      catch (e) { setPhotoStatus(`${coupleName(p)}: ${e.message}`, true); }
      finally { btn.disabled = false; btn.textContent = 'Download'; }
    });
    li.append(thumb(p), cap, btn);
    return li;
  }));
}

let autoDelete = false;
async function afterSaved(p, quiet) {
  const data = await api('/api/picture', { method: 'POST', body: JSON.stringify({ id: p.id, action: 'saved' }) });
  setTotals(data.totals);
  if (quiet) return;
  if (data.deleted) {
    photos = photos.filter((x) => x.id !== p.id);
    renderPhotos();
    setPhotoStatus(`${coupleName(p)}: saved, and removed from the database. They stay marked as picture received.`);
  } else setPhotoStatus(`${coupleName(p)}: saved.`);
}

async function loadPhotos(keepStatus) {
  if (!keepStatus) setPhotoStatus('Loading photos…');
  try {
    const data = await api('/api/photos');
    photos = data.photos;
    renderPhotos();
    if (!keepStatus) setPhotoStatus(photos.length ? '' : 'No pictures waiting in the database.');
  } catch (e) {
    if (e instanceof AuthError) return toLogin();
    setPhotoStatus(e.message, true);
  }
}

async function downloadAll() {
  if (downloading || !photos.length) return;
  downloading = true;
  const btn = $('download-all');
  btn.disabled = true;
  let failed = 0;
  for (let i = 0; i < photos.length; i++) {
    setPhotoStatus(`Downloading ${i + 1} of ${photos.length}…`);
    try { await downloadPhoto(photos[i]); await afterSaved(photos[i], true); } catch { failed++; }
    await new Promise((r) => setTimeout(r, 400)); // let the browser handle each save
  }
  downloading = false;
  btn.disabled = false;
  if (autoDelete) await loadPhotos(true);
  setPhotoStatus(failed ? `Done. ${failed} of ${photos.length} could not be downloaded.` : `Done. ${photos.length} photos downloaded.`, failed > 0);
}

async function loadSettings() {
  $('settings-status').textContent = '';
  try {
    const d = await api('/api/settings');
    autoDelete = d.autoDelete;
    $('auto-delete').checked = d.autoDelete;
    const mb = (d.stored.bytes / 1048576).toFixed(1);
    $('storage-info').textContent = `${d.stored.count} ${d.stored.count === 1 ? 'picture' : 'pictures'} stored in the database (${mb} MB).`;
  } catch (e) {
    if (e instanceof AuthError) return toLogin();
    $('settings-status').textContent = e.message;
  }
}

async function saveAutoDelete() {
  const box = $('auto-delete');
  box.disabled = true;
  try {
    const d = await api('/api/settings', { method: 'POST', body: JSON.stringify({ autoDelete: box.checked }) });
    autoDelete = d.autoDelete;
    $('settings-status').textContent = d.autoDelete ? 'Saved. Pictures will be removed from the database after they are downloaded.' : 'Saved. Pictures stay in the database after download.';
  } catch (e) {
    box.checked = !box.checked;
    if (e instanceof AuthError) return toLogin();
    $('settings-status').textContent = `Could not save: ${e.message}`;
  } finally { box.disabled = false; }
}

function showTab(name) {
  $('view-checkin').hidden = name !== 'checkin';
  $('view-photos').hidden = name !== 'photos';
  $('view-settings').hidden = name !== 'settings';
  for (const t of ['checkin', 'photos', 'settings']) {
    const el = $('tab-' + t);
    if (t === name) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
  }
  if (name === 'photos') { loadPhotos(); loadSettings(); }
  if (name === 'settings') loadSettings();
}

function button(text, cls) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = text;
  return b;
}

function ask(text, yes, no, onYes) {
  const dlg = $('confirm');
  $('confirm-text').textContent = text;
  $('confirm-yes').textContent = yes;
  $('confirm-no').textContent = no;
  dlg.returnValue = '';
  dlg.addEventListener('close', function onClose() {
    dlg.removeEventListener('close', onClose);
    if (dlg.returnValue === 'ok') onYes();
  });
  dlg.showModal();
}

function confirmUndo(g) {
  ask(`Undo check-in for ${coupleName(g)}?`, 'Undo check-in', 'Keep present', () => mark(g, false));
}

function confirmRemove(g) {
  delTarget = g;
  $('del-text').textContent = `Permanently remove the RSVP of ${coupleName(g)} (${rsvpNo(g.id)})${g.photo_url ? ' and their wedding picture' : ''}? This cannot be undone.`;
  $('del-pin').value = '';
  $('del-error').hidden = true;
  $('del-yes').disabled = false;
  $('del-yes').textContent = 'Remove record';
  $('del').showModal();
  $('del-pin').focus();
}

let delTarget = null;
async function removeRecord(ev) {
  ev.preventDefault();
  const g = delTarget;
  const pin = $('del-pin').value;
  const err = $('del-error');
  if (!g) return;
  if (!pin) { err.textContent = 'Enter the staff PIN.'; err.hidden = false; return $('del-pin').focus(); }
  err.hidden = true;
  $('del-yes').disabled = true;
  $('del-yes').textContent = 'Removing…';
  try {
    const data = await api('/api/remove', { method: 'POST', body: JSON.stringify({ id: g.id, pin }) });
    $('del').close();
    setTotals(data.totals);
    setStatus(data.hadPhoto && !data.photoRemoved
      ? 'Record removed. The old picture link could not be deleted automatically.'
      : 'Record removed.');
    search();
  } catch (e) {
    if (e instanceof AuthError) { $('del').close(); return toLogin(); }
    err.textContent = e.message;
    err.hidden = false;
    $('del-pin').select();
  } finally {
    $('del-pin').value = $('del').open ? $('del-pin').value : '';
    $('del-yes').disabled = false;
    $('del-yes').textContent = 'Remove record';
  }
}

async function mark(g, present, btn) {
  const before = g.present_at;
  // Optimistic update
  g.present_at = present ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null;
  const t = { present: +$('present-count').textContent + (present ? 1 : -1), registered: +$('registered-count').textContent };
  setTotals(t);
  if (btn) btn.disabled = true;
  render();
  busy++;
  searchSeq++; // throw away a background refresh already in flight: it would show the old state
  try {
    const data = await api('/api/present', { method: 'POST', body: JSON.stringify({ id: g.id, present }) });
    Object.assign(g, data.guest);
    // the list may have been replaced meanwhile: update the object that is on screen now
    const cur = guests.find((x) => x.id === g.id);
    if (cur && cur !== g) Object.assign(cur, data.guest);
    setTotals(data.totals, data.stamp);
    setStatus('');
    render();
  } catch (e) {
    g.present_at = before;
    const cur = guests.find((x) => x.id === g.id);
    if (cur && cur !== g) cur.present_at = before;
    render();
    refreshTotals();
    if (e instanceof AuthError) return toLogin();
    setStatus(`Could not save: ${e.message}`, true);
  } finally { busy--; }
}

async function search(quiet = false) {
  const seq = ++searchSeq;
  const q = $('q').value.trim();
  if (!quiet) setStatus('Searching…');
  try {
    const data = await api('/api/guests?q=' + encodeURIComponent(q));
    if (seq !== searchSeq) return;
    setTotals(data.totals, data.stamp);
    // background refresh: skip the redraw when nothing on screen changed (keeps focus and scroll)
    const same = quiet && JSON.stringify(data.guests) === JSON.stringify(guests);
    guests = data.guests;
    if (!same) render();
    if (quiet) return;
    if (!guests.length) setStatus(q ? "No couple found. Check the spelling or try the wife's name." : 'No couples have registered yet.');
    else setStatus(q ? '' : 'Most recent registrations');
  } catch (e) {
    if (seq !== searchSeq) return;
    if (e instanceof AuthError) return toLogin();
    setStatus(e.message, true);
  }
}

async function refreshTotals() {
  await pulse(true);
}

// ---- "feels live": ask a tiny endpoint every few seconds whether anything changed ----
// Answer is {same:true} (a few bytes) almost every time; the list reloads only when the stamp moved,
// e.g. another secretary checked someone in or a new couple registered.
const PULSE_MS = 4000;
let pulseFails = 0;
async function pulse(force = false) {
  clearTimeout(refreshTimer);
  if ($('app').hidden) return;
  if (!document.hidden || force) {
    try {
      const data = await api('/api/pulse?since=' + encodeURIComponent(force ? '' : stamp));
      pulseFails = 0;
      if (!data.same) {
        setTotals(data.totals, data.stamp);
        // don't redraw while someone is typing a search or a check-in is saving
        if (!busy && !debounce && !$('view-checkin').hidden) search(true);
      }
    } catch (e) {
      if (e instanceof AuthError) return toLogin();
      pulseFails++;
    }
  }
  // back off gently when offline or the server is struggling (4s → up to 30s)
  refreshTimer = setTimeout(pulse, Math.min(30000, PULSE_MS * 2 ** Math.min(pulseFails, 3)));
}

function startApp() {
  show('app');
  showTab('checkin');
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(pulse, PULSE_MS);
  // iPhone Safari has no built-in QR reader: fetch the fallback while the phone is idle,
  // so the scanner opens instantly later
  if (!('BarcodeDetector' in window)) (window.requestIdleCallback || setTimeout)(() => { try { if (window.Worker) { scanWorker ??= new Worker('/scan-worker.js'); } else loadJsQR().catch(() => {}); } catch { /* ignore */ } }, { timeout: 3000 });
  search();
  $('q').focus();
}

document.addEventListener('DOMContentLoaded', async () => {
  $('login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = $('login-error');
    const btn = $('login-btn');
    const pin = $('pin').value;
    err.hidden = true;
    if (!pin) { err.textContent = 'Please enter the staff PIN.'; err.hidden = false; return; }
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    try {
      await api('/api/login', { method: 'POST', body: JSON.stringify({ pin }) });
      $('pin').value = '';
      startApp();
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
      $('pin').select();
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign in';
    }
  });

  $('tab-checkin').addEventListener('click', () => showTab('checkin'));
  $('tab-photos').addEventListener('click', () => showTab('photos'));
  $('tab-settings').addEventListener('click', () => showTab('settings'));
  $('auto-delete').addEventListener('change', saveAutoDelete);
  $('hide-present').checked = hidePresent;
  $('hide-present').addEventListener('change', (e) => {
    hidePresent = e.target.checked;
    localStorage.setItem('bn_hidePresent', hidePresent ? '1' : '0');
    $('settings-status').textContent = hidePresent ? 'Saved on this device. Checked-in couples are hidden from your list.' : 'Saved on this device. Checked-in couples are shown again.';
    render();
  });
  $('download-all').addEventListener('click', downloadAll);
  $('del-form').addEventListener('submit', removeRecord);
  $('del-no').addEventListener('click', () => $('del').close());
  $('del').addEventListener('close', () => { $('del-pin').value = ''; delTarget = null; });
  $('viewer').addEventListener('close', () => { $('viewer-img').removeAttribute('src'); });

  $('q').addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => { debounce = 0; search(); }, 250);
  });
  // coming back to the tab or regaining signal: catch up right away
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pulse(); });
  window.addEventListener('online', () => { pulseFails = 0; pulse(); });

  $('logout').addEventListener('click', async () => {
    try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
    toLogin();
  });

  try {
    // already signed in: startApp() loads the list (one request instead of two)
    await api('/api/pulse?since=');
    startApp();
  } catch (e) {
    if (e instanceof AuthError) toLogin();
    else { show('boot'); $('boot').textContent = e.message; $('boot').classList.add('is-error'); }
  }
});

// ---- QR scanner: BarcodeDetector when the browser has it, else the vendored jsQR ----
let scanStream = null;
let scanLoop = 0;
let scanBusy = false;
let scanGuest = null;
let jsqrReady = null;

function loadJsQR() {
  if (window.jsQR) return Promise.resolve();
  jsqrReady ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/vendor/jsQR.js';
    s.onload = resolve;
    s.onerror = () => { jsqrReady = null; reject(new Error('Could not load the QR reader. Type the RSVP number instead.')); };
    document.head.append(s);
  });
  return jsqrReady;
}

let detectorP = null;
function getDetector() {
  detectorP ??= makeDetector().catch((e) => { detectorP = null; throw e; });
  return detectorP;
}

async function makeDetector() {
  if ('BarcodeDetector' in window) {
    try {
      const formats = await window.BarcodeDetector.getSupportedFormats();
      if (formats.includes('qr_code')) {
        const d = new window.BarcodeDetector({ formats: ['qr_code'] });
        return async (video) => (await d.detect(video))[0]?.rawValue;
      }
    } catch { /* fall back to jsQR */ }
  }
  // no built-in reader (iPhone Safari): decode in a background worker with the vendored jsQR
  if (window.Worker) {
    try { return workerDetector(); } catch { /* fall through to main-thread jsQR */ }
  }
  await loadJsQR();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let n = 0;
  return async (video) => {
    const img = grabFrame(video, canvas, ctx, n++);
    return img && window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data;
  };
}

// Alternate what we read each frame: the centre square at good detail (ticket held in the frame),
// then the whole picture (ticket held off-centre or far away). Small enough to decode in ~20–40 ms.
function grabFrame(video, canvas, ctx, n) {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h) return null;
  let sx = 0, sy = 0, sw = w, sh = h, max = 720;
  if (n % 2 === 0) { const side = Math.round(Math.min(w, h) * 0.8); sx = (w - side) / 2; sy = (h - side) / 2; sw = sh = side; max = 600; }
  const scale = Math.min(1, max / Math.max(sw, sh));
  canvas.width = Math.round(sw * scale); canvas.height = Math.round(sh * scale);
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

let scanWorker = null;
function workerDetector() {
  scanWorker ??= new Worker('/scan-worker.js');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let n = 0, seq = 0;
  return (video) => new Promise((resolve) => {
    const img = grabFrame(video, canvas, ctx, n);
    if (!img) return resolve(undefined);
    const id = ++seq;
    const done = (e) => { if (e.data.id !== id) return; scanWorker.removeEventListener('message', done); clearTimeout(t); resolve(e.data.text); };
    // stuck on a slow frame: start a fresh worker so later frames do not queue behind it
    const t = setTimeout(() => {
      scanWorker.removeEventListener('message', done);
      try { scanWorker.terminate(); } catch { /* ignore */ }
      scanWorker = new Worker('/scan-worker.js');
      resolve(undefined);
    }, 1500);
    scanWorker.addEventListener('message', done);
    // every 4th frame also tries light-on-dark codes (phone screens in dark mode)
    scanWorker.postMessage({ id, buf: img.data.buffer, w: img.width, h: img.height, invert: n++ % 4 === 3 }, [img.data.buffer]);
  });
}

function setScanStatus(text, isError = false) {
  $('scan-status').textContent = text;
  $('scan-status').classList.toggle('is-error', isError);
}

// stop looking for codes but keep the camera running, so "Scan next" is instant
function pauseScan() {
  cancelAnimationFrame(scanLoop);
  scanLoop = 0;
  $('scan-video').pause();
}

let lastCode = '';
let lastAt = 0;
let nextTimer = 0;
function runScan(detect) {
  const video = $('scan-video');
  let last = 0;
  const every = scanWorker ? 60 : 'BarcodeDetector' in window ? 100 : 180; // worker: next frame as soon as the last is decoded
  const tick = async (now) => {
    if (!scanStream || !scanLoop) return;
    if (!scanBusy && now - last > every) {
      last = now;
      let raw;
      try { raw = await detect(video); } catch { raw = undefined; }
      if (!scanLoop || scanBusy) return void (scanLoop && (scanLoop = requestAnimationFrame(tick)));
      // the ticket just handled is often still in view: ignore it for a few seconds
      if (raw && !(raw === lastCode && now - lastAt < 4000)) {
        lastCode = raw; lastAt = now;
        pauseScan();
        lookup(raw);
        return;
      }
    }
    scanLoop = requestAnimationFrame(tick);
  };
  cancelAnimationFrame(scanLoop); // never two loops feeding detect()
  scanLoop = requestAnimationFrame(tick);
}

function stopCamera() {
  camGen++; // a camera still starting up is stopped as soon as it arrives
  clearTimeout(nextTimer);
  cancelAnimationFrame(scanLoop);
  scanLoop = 0;
  if (scanStream) for (const t of scanStream.getTracks()) t.stop();
  scanStream = null;
  $('scan-video').srcObject = null;
  torchOn = false;
  $('scan-torch').hidden = true;
  $('scan-switch').hidden = true;
}

// camera extras: torch (where the phone supports it) and front/back switching
let torchOn = false;
let camIndex = -1; // -1 = let the browser pick the back camera
let camIds = [];

function updateTorchBtn() {
  $('scan-torch').setAttribute('aria-pressed', String(torchOn));
  $('scan-torch-lbl').textContent = torchOn ? 'Light off' : 'Light on';
}

async function setupCamTools() {
  const track = scanStream?.getVideoTracks()[0];
  if (!track) return;
  const caps = track.getCapabilities?.() || {};
  $('scan-torch').hidden = !caps.torch;
  updateTorchBtn();
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    camIds = devs.filter((d) => d.kind === 'videoinput').map((d) => d.deviceId).filter(Boolean);
  } catch { camIds = []; }
  if (scanStream) $('scan-switch').hidden = camIds.length < 2;
}

async function toggleTorch() {
  const track = scanStream?.getVideoTracks()[0];
  if (!track) return;
  try {
    await track.applyConstraints({ advanced: [{ torch: !torchOn }] });
    torchOn = !torchOn;
    updateTorchBtn();
  } catch { $('scan-torch').hidden = true; }
}

function switchCamera() {
  if (camIds.length < 2) return;
  const cur = scanStream?.getVideoTracks()[0]?.getSettings?.().deviceId;
  const at = Math.max(camIds.indexOf(cur), camIndex);
  camIndex = (at + 1) % camIds.length;
  stopCamera();
  startCamera();
}

let camGen = 0;   // which startCamera call is current (overlapping calls must not leak a stream)
let scanSeq = 0;  // which scan/lookup is current: late replies for an older ticket are ignored
async function startCamera() {
  clearTimeout(nextTimer);
  scanSeq++;
  scanBusy = false; // a lookup still waiting belongs to the old scan and is ignored
  scanGuest = null;
  $('scan-result').hidden = true;
  $('scan-result').classList.remove('is-ok', 'is-dup');
  $('scan-cam').hidden = false;
  // camera already open: just resume (no permission prompt, no warm-up)
  if (scanStream && scanStream.getVideoTracks()[0]?.readyState === 'live') {
    try { await $('scan-video').play(); } catch { /* keeps showing last frame */ }
    setScanStatus('Point the camera at the guest’s QR code.');
    return runScan(await getDetector());
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    $('scan-cam').hidden = true;
    return setScanStatus('This browser cannot open the camera. Type the RSVP number below.', true);
  }
  if (scanStream) stopCamera(); // ended/dead stream: release it before asking for a new one
  setScanStatus('Starting camera…');
  try {
    const detect = await getDetector();
    const video0 = camIndex >= 0 && camIds[camIndex]
      ? { deviceId: { exact: camIds[camIndex] } }
      : { facingMode: 'environment' };
    const gen = ++camGen;
    const stream = await navigator.mediaDevices.getUserMedia({ video: { ...video0, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }, audio: false });
    // another start/stop happened while waiting (tab hidden, Scan next, switch camera, closed): drop this one
    if (gen !== camGen || !$('scanner').open || document.hidden) { for (const t of stream.getTracks()) t.stop(); return; }
    scanStream = stream;
    // sharp focus on a ticket held close: continuous autofocus where the phone allows it
    try {
      const track = scanStream.getVideoTracks()[0];
      const caps = track.getCapabilities?.() || {};
      const adv = {};
      if (caps.focusMode?.includes('continuous')) adv.focusMode = 'continuous';
      if (caps.exposureMode?.includes('continuous')) adv.exposureMode = 'continuous';
      if (Object.keys(adv).length) await track.applyConstraints({ advanced: [adv] });
    } catch { /* not supported: browser default */ }
    if (!$('scanner').open) return stopCamera();
    const video = $('scan-video');
    video.srcObject = scanStream;
    await video.play();
    setupCamTools();
    setScanStatus('Point the camera at the guest’s QR code.');
    runScan(detect);
  } catch (e) {
    stopCamera();
    $('scan-cam').hidden = true;
    const denied = e?.name === 'NotAllowedError' || e?.name === 'SecurityError';
    setScanStatus(denied ? 'Camera permission was blocked. Allow the camera in the browser settings, or type the RSVP number below.'
      : e?.name === 'NotFoundError' ? 'No camera found. Type the RSVP number below.'
      : (e?.message || 'Could not start the camera.'), true);
  }
}

function showScanGuest(g) {
  scanGuest = g;
  $('scan-cam').hidden = true;
  $('scan-result').hidden = false;
  $('scan-no').textContent = rsvpNo(g.id);
  $('scan-name').replaceChildren(...nameLines(g).map((n) => { const s = document.createElement('span'); s.textContent = n; return s; }));
  const st = $('scan-state');
  const btn = $('scan-checkin');
  $('scan-result').classList.toggle('is-dup', Boolean(g.present_at));
  $('scan-result').classList.remove('is-ok');
  if (g.present_at) {
    st.textContent = `Already checked in at ${fmtTime(g.present_at)}`;
    st.classList.add('is-ok');
    btn.hidden = true;
  } else {
    st.textContent = 'Not checked in yet';
    st.classList.remove('is-ok');
    btn.hidden = false;
    btn.disabled = false;
    btn.textContent = 'Check in';
  }
  setScanStatus('');
  (g.present_at ? $('scan-next') : btn).focus();
}

async function lookup(code) {
  const seq = ++scanSeq; // a newer scan replaces an older lookup still waiting for its answer
  scanBusy = true;
  setScanStatus('Checking ticket…');
  try {
    const data = await api('/api/scan', { method: 'POST', body: JSON.stringify({ code: String(code) }) });
    if (seq !== scanSeq) return;
    if (navigator.vibrate) navigator.vibrate(60);
    showScanGuest(data.guest);
  } catch (e) {
    if (e instanceof AuthError) { closeScanner(); return toLogin(); }
    if (seq !== scanSeq) return;
    $('scan-result').hidden = true;
    setScanStatus(e.message, true);
    if (navigator.vibrate) navigator.vibrate([40, 60, 40]);
    // bad/unknown ticket: keep the camera up and resume looking after a moment
    if ($('scanner').open && scanStream) nextTimer = setTimeout(() => { if ($('scanner').open && !scanGuest) startCamera(); }, 1500);
  } finally {
    if (seq === scanSeq) scanBusy = false;
  }
}

async function scanCheckIn() {
  const g = scanGuest;
  if (!g) return;
  const btn = $('scan-checkin');
  btn.disabled = true;
  btn.textContent = 'Checking in…';
  $('scan-next').disabled = true; // finish this couple before scanning the next
  try {
    const data = await api('/api/present', { method: 'POST', body: JSON.stringify({ id: g.id, present: true }) });
    setTotals(data.totals, data.stamp);
    const inList = guests.find((x) => x.id === g.id);
    if (inList) { Object.assign(inList, data.guest); render(); }
    if (scanGuest !== g) return; // the screen moved on to another ticket: don't show this one over it
    showScanGuest(data.guest);
    $('scan-result').classList.remove('is-dup');
    $('scan-result').classList.add('is-ok');
    $('scan-state').textContent = `Checked in at ${fmtTime(data.guest.present_at)} — welcome!`;
    if (navigator.vibrate) navigator.vibrate(120);
    // back to the camera by itself for the next couple in line
    if (scanStream) {
      setScanStatus('Next scan in a moment…');
      nextTimer = setTimeout(() => { if ($('scanner').open && scanGuest?.id === g.id) startCamera(); }, 2500);
    }
  } catch (e) {
    if (e instanceof AuthError) { closeScanner(); return toLogin(); }
    if (scanGuest !== g) return;
    btn.disabled = false;
    btn.textContent = 'Check in';
    setScanStatus(`Could not save: ${e.message}`, true);
  } finally {
    $('scan-next').disabled = false;
  }
}

function openScanner() {
  $('scan-code').value = '';
  setScanStatus('');
  $('scanner').showModal();
  startCamera();
}

function closeScanner() {
  stopCamera();
  if ($('scanner').open) $('scanner').close();
}

document.addEventListener('DOMContentLoaded', () => {
  $('scan-open').addEventListener('click', openScanner);
  $('scan-close').addEventListener('click', closeScanner);
  $('scanner').addEventListener('close', stopCamera);
  $('scan-next').addEventListener('click', () => { $('scan-code').value = ''; startCamera(); });
  $('scan-checkin').addEventListener('click', scanCheckIn);
  $('scan-torch').addEventListener('click', toggleTorch);
  $('scan-switch').addEventListener('click', switchCamera);
  $('scan-manual').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const v = $('scan-code').value.trim();
    if (!v) return setScanStatus('Type the RSVP number from the guest’s ticket.', true);
    pauseScan();
    $('scan-code').blur();
    lookup(v);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCamera();
    else if ($('scanner').open && !scanGuest && !scanBusy) startCamera();
  });
});
