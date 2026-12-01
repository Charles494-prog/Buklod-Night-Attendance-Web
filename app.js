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
}

function setStatus(text, isError = false) {
  $('status').textContent = text;
  $('status').classList.toggle('is-error', isError);
}

function render() {
  const list = $('list');
  list.replaceChildren(...guests.map(renderGuest));
}

const TRASH_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';

function renderGuest(g) {
  const li = document.createElement('li');
  li.className = 'guest' + (g.present_at ? ' is-present' : '');
  const info = document.createElement('div');
  info.className = 'guest-name';
  info.textContent = coupleName(g);
  const no = document.createElement('span');
  no.className = 'guest-no';
  no.textContent = rsvpNo(g.id);
  info.append(' ', no);

  const actions = document.createElement('div');
  actions.className = 'guest-actions';
  if (g.present_at) {
    const meta = document.createElement('div');
    meta.className = 'guest-meta';
    meta.innerHTML = CHECK_SVG;
    meta.append(document.createTextNode(`Present ${fmtTime(g.present_at)}`));
    info.append(meta);
    const undo = button('Undo', 'btn btn-ghost');
    undo.setAttribute('aria-label', `Undo check-in for Mr. ${g.husband} and Mrs. ${g.wife}`);
    undo.addEventListener('click', () => confirmUndo(g));
    actions.append(undo);
  } else {
    const btn = button('Present', 'btn btn-gold');
    btn.setAttribute('aria-label', `Mark Mr. ${g.husband} and Mrs. ${g.wife} present`);
    btn.addEventListener('click', () => mark(g, true, btn));
    actions.append(btn);
  }
  const rm = button('', 'btn btn-icon btn-remove');
  rm.innerHTML = TRASH_SVG;
  rm.setAttribute('aria-label', `Remove the RSVP of Mr. ${g.husband} and Mrs. ${g.wife}`);
  rm.title = 'Remove record';
  rm.addEventListener('click', () => confirmRemove(g));
  actions.append(rm);
  if (g.photo_url) li.append(thumb(g));
  li.append(info, actions);
  return li;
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
      try { await downloadPhoto(p); setPhotoStatus(''); }
      catch (e) { setPhotoStatus(`${coupleName(p)}: ${e.message}`, true); }
      finally { btn.disabled = false; btn.textContent = 'Download'; }
    });
    li.append(thumb(p), cap, btn);
    return li;
  }));
}

async function loadPhotos() {
  setPhotoStatus('Loading photos…');
  try {
    const data = await api('/api/photos');
    photos = data.photos;
    renderPhotos();
    setPhotoStatus(photos.length ? '' : 'No couple has uploaded a photo yet.');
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
    try { await downloadPhoto(photos[i]); } catch { failed++; }
    await new Promise((r) => setTimeout(r, 400)); // let the browser handle each save
  }
  downloading = false;
  btn.disabled = false;
  setPhotoStatus(failed ? `Done. ${failed} of ${photos.length} could not be downloaded.` : `Done. ${photos.length} photos downloaded.`, failed > 0);
}

function showTab(name) {
  $('view-checkin').hidden = name !== 'checkin';
  $('view-photos').hidden = name !== 'photos';
  for (const t of ['checkin', 'photos']) {
    const el = $('tab-' + t);
    if (t === name) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
  }
  if (name === 'photos') loadPhotos();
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
      ? 'Record removed. The picture could not be deleted automatically; delete it in Vercel → Storage → Blob.'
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

// ---------- live RSVP countdown (reminder only; RSVPs stay open) ----------
const RSVP_DEADLINE = Date.parse('2026-12-02T21:00:00+08:00'); // Wednesday 9:00 PM, Manila
function tickCountdown() {
  const box = $('countdown');
  if (!box) return;
  const diff = RSVP_DEADLINE - Date.now(), ended = diff <= 0;
  let t = Math.floor(Math.abs(diff) / 1000);
  const d = Math.floor(t / 86400); t -= d * 86400;
  const h = Math.floor(t / 3600); t -= h * 3600;
  const m = Math.floor(t / 60), sec = t - m * 60;
  const pad = (n) => String(n).padStart(2, '0');
  $('cd-d').textContent = d; $('cd-h').textContent = pad(h); $('cd-m').textContent = pad(m); $('cd-s').textContent = pad(sec);
  $('cd-label').textContent = ended ? 'Registration period ended' : 'Registration ends in';
  $('cd-note').textContent = ended
    ? 'Ended Wednesday, December 2, 2026 at 9:00 PM. The time above is how long ago. Late registrations are still accepted.'
    : 'RSVP reminder: Wednesday, December 2, 2026 at 9:00 PM. Late registrations are still accepted.';
  box.classList.toggle('ended', ended);
  box.classList.toggle('soon', !ended && diff < 3 * 3600 * 1000);
}
tickCountdown();
setInterval(tickCountdown, 1000);
