'use strict';

const $ = (id) => document.getElementById(id);
const timeFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Manila' });
const CHECK_SVG = '<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="m7.5 12.5 3 3 6-6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

let guests = [];
let searchSeq = 0;
let debounce;
let refreshTimer;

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
  clearInterval(refreshTimer);
  guests = [];
  $('list').replaceChildren();
  show('login');
  $('pin').value = '';
  $('pin').focus();
}

function fmtTime(sqlUtc) {
  // SQLite datetime('now') is UTC "YYYY-MM-DD HH:MM:SS".
  const d = new Date(sqlUtc.replace(' ', 'T') + 'Z');
  return isNaN(d) ? '' : timeFmt.format(d);
}

function setTotals(t) {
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
  return i(g.husband) + i(g.wife);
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
  const h = document.createElement('span'); h.textContent = `Mr. ${g.husband}`;
  const w = document.createElement('span'); w.textContent = `Mrs. ${g.wife}`;
  name.append(h, w);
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
    undo.setAttribute('aria-label', `Undo check-in for Mr. ${g.husband} and Mrs. ${g.wife}`);
    undo.addEventListener('click', () => confirmUndo(g));
    actions.append(undo);
  } else {
    const btn = button('Check in', 'btn btn-gold btn-main');
    btn.setAttribute('aria-label', `Check in Mr. ${g.husband} and Mrs. ${g.wife}`);
    btn.addEventListener('click', () => mark(g, true, btn));
    actions.append(btn);
  }
  const row = document.createElement('div');
  row.className = 'guest-tools';
  const pic = button('', 'btn btn-icon btn-pic' + (g.photo_received ? ' on' : ''));
  pic.innerHTML = PIC_SVG;
  const uploaded = g.has_photo && !g.photo_received_at;
  pic.title = g.photo_received ? (uploaded ? 'Picture uploaded by the couple' : 'Picture received – tap to undo') : 'Mark picture as received';
  pic.setAttribute('aria-label', `${pic.title}: Mr. ${g.husband} and Mrs. ${g.wife}`);
  pic.setAttribute('aria-pressed', String(g.photo_received));
  if (uploaded) pic.disabled = true;
  pic.addEventListener('click', () => setPicture(g, g.photo_received ? 'unreceived' : 'received', pic));
  const rm = button('', 'btn btn-icon btn-remove');
  rm.innerHTML = TRASH_SVG;
  rm.setAttribute('aria-label', `Remove the RSVP of Mr. ${g.husband} and Mrs. ${g.wife}`);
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
  try {
    const data = await api('/api/picture', { method: 'POST', body: JSON.stringify({ id: g.id, action }) });
    Object.assign(g, data.guest);
    setTotals(data.totals);
    setStatus(action === 'received' ? `Picture marked as received for ${coupleName(g)}.` : action === 'unreceived' ? `Picture mark removed for ${coupleName(g)}.` : '');
    render();
    return data;
  } catch (e) {
    if (btn) btn.disabled = false;
    if (e instanceof AuthError) return toLogin();
    setStatus(`Could not save: ${e.message}`, true);
  }
}

function coupleName(g) {
  return `Mr. ${g.husband} & Mrs. ${g.wife}`;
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
  img.src = g.photo_url;
  img.addEventListener('error', () => { b.hidden = true; });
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
  a.download = `${safeName(p.husband)}-${safeName(p.wife)}.${extFor(blob.type, p.photo_url)}`;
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
  ask(`Undo check-in for Mr. ${g.husband} & Mrs. ${g.wife}?`, 'Undo check-in', 'Keep present', () => mark(g, false));
}

function confirmRemove(g) {
  ask(`Permanently remove the RSVP of Mr. ${g.husband} & Mrs. ${g.wife} (${rsvpNo(g.id)})${g.photo_url ? ' and their wedding picture' : ''}? This cannot be undone.`,
    'Remove record', 'Cancel', () => removeRecord(g));
}

async function removeRecord(g) {
  setStatus('Removing…');
  try {
    const data = await api('/api/remove', { method: 'POST', body: JSON.stringify({ id: g.id }) });
    setTotals(data.totals);
    setStatus(data.hadPhoto && !data.photoRemoved
      ? 'Record removed. The old picture link could not be deleted automatically.'
      : 'Record removed.');
    search();
  } catch (e) {
    if (e instanceof AuthError) return toLogin();
    setStatus(`Could not remove: ${e.message}`, true);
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
  try {
    const data = await api('/api/present', { method: 'POST', body: JSON.stringify({ id: g.id, present }) });
    Object.assign(g, data.guest);
    setTotals(data.totals);
    setStatus('');
    render();
  } catch (e) {
    g.present_at = before;
    render();
    refreshTotals();
    if (e instanceof AuthError) return toLogin();
    setStatus(`Could not save: ${e.message}`, true);
  }
}

async function search() {
  const seq = ++searchSeq;
  const q = $('q').value.trim();
  setStatus('Searching…');
  try {
    const data = await api('/api/guests?q=' + encodeURIComponent(q));
    if (seq !== searchSeq) return;
    guests = data.guests;
    setTotals(data.totals);
    render();
    if (!guests.length) setStatus(q ? "No couple found. Check the spelling or try the wife's name." : 'No couples have registered yet.');
    else setStatus(q ? '' : 'Most recent registrations');
  } catch (e) {
    if (seq !== searchSeq) return;
    if (e instanceof AuthError) return toLogin();
    setStatus(e.message, true);
  }
}

async function refreshTotals() {
  try {
    const data = await api('/api/guests?q=' + encodeURIComponent($('q').value.trim()));
    setTotals(data.totals);
  } catch (e) {
    if (e instanceof AuthError) toLogin();
  }
}

function startApp() {
  show('app');
  showTab('checkin');
  clearInterval(refreshTimer);
  refreshTimer = setInterval(() => { if (!document.hidden) refreshTotals(); }, 20000);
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
  $('viewer').addEventListener('close', () => { $('viewer-img').removeAttribute('src'); });

  $('q').addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(search, 250);
  });

  $('logout').addEventListener('click', async () => {
    try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
    toLogin();
  });

  try {
    const data = await api('/api/guests?q=');
    guests = data.guests;
    show('app');
    startApp();
  } catch (e) {
    if (e instanceof AuthError) toLogin();
    else { show('boot'); $('boot').textContent = e.message; $('boot').classList.add('is-error'); }
  }
});
