// Local smoke test (not deployed). Run: node scripts/smoke.mjs
// Uses a throwaway local libSQL file database; no Turso account needed.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbFile = path.join(root, 'test.db');
fs.rmSync(dbFile, { force: true });
process.env.TURSO_DATABASE_URL = 'file:' + dbFile;
process.env.STAFF_PIN = '2468';
process.env.SESSION_SECRET = 'smoke-test-secret-0123456789abcdef';
process.env.RSVP_QR_SECRET = 'smoke-qr-secret';
import crypto from 'node:crypto';

const routes = {};
for (const name of ['login', 'logout', 'guests', 'present', 'photos', 'remove', 'picture', 'settings', 'photo', 'scan', 'pulse', 'thumb']) {
  routes['/api/' + name] = (await import(path.join(root, 'api', name + '.js'))).default;
}
const { db, ensureSchema } = await import(path.join(root, 'api', '_lib.js'));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (routes[u.pathname]) return routes[u.pathname](req, res);
  const file = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
  if (!['index.html', 'app.js', 'style.css'].includes(file)) { res.statusCode = 404; return res.end(); }
  res.setHeader('Content-Type', types[path.extname(file)]);
  res.end(fs.readFileSync(path.join(root, file)));
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;

const call = (p, { method = 'GET', body, cookie } = {}) =>
  fetch(base + p, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });

let passed = 0;
const ok = (msg) => { passed++; console.log('ok -', msg); };

try {
  let r = await call('/api/login', { method: 'POST', body: { pin: '0000' } });
  assert.equal(r.status, 401); assert.ok((await r.json()).error); ok('wrong PIN -> 401');

  r = await call('/api/login', { method: 'POST', body: { pin: 1234 } });
  assert.equal(r.status, 400); ok('non-string PIN -> 400');

  r = await call('/api/login', { method: 'POST', body: '{bad json' });
  assert.equal(r.status, 400); ok('bad JSON -> 400');

  r = await call('/api/login', { method: 'POST', body: { pin: '2468' } });
  assert.equal(r.status, 200);
  const setCookie = r.headers.get('set-cookie');
  assert.match(setCookie, /^bn_staff=[^;]+\./);
  for (const a of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=43200']) assert.ok(setCookie.includes(a), a);
  const cookie = setCookie.split(';')[0];
  ok('right PIN sets signed HttpOnly/Secure/SameSite=Strict cookie');

  r = await call('/api/guests');
  assert.equal(r.status, 401); ok('guests without cookie -> 401');

  r = await call('/api/guests', { cookie: cookie.slice(0, -2) + 'xx' });
  assert.equal(r.status, 401); ok('tampered cookie -> 401');

  r = await call('/api/guests', { method: 'POST', cookie });
  assert.equal(r.status, 405); ok('wrong method -> 405');

  await ensureSchema();
  await db().batch([
    { sql: 'INSERT INTO rsvps (husband, wife, search, photo_url) VALUES (?, ?, ?, ?)', args: ['Juan Dela Cruz', 'Maria Dela Cruz', 'juan dela cruz maria dela cruz', 'https://abc123.public.blob.vercel-storage.com/juan.jpg'] },
    { sql: 'INSERT INTO rsvps (husband, wife, search) VALUES (?, ?, ?)', args: ['Pedro Santos', 'Ana_Lim Santos', 'pedro santos ana_lim santos'] },
  ], 'write');

  const cols = (await db().execute('PRAGMA table_info(rsvps)')).rows.map((c) => c.name);
  assert.deepEqual(cols, ['id', 'husband', 'wife', 'search', 'photo_url', 'created_at', 'present_at', 'consent_at', 'photo_received_at', 'solo']);
  await db().execute('ALTER TABLE rsvps ADD COLUMN consent_at TEXT').then(() => assert.fail('expected duplicate'), (e) => assert.match(e.message, /duplicate column/i));
  ok('schema has consent_at; duplicate-column error is what ensureSchema ignores');

  r = await call('/api/guests?q=', { cookie });
  let d = await r.json();
  assert.equal(r.status, 200); assert.equal(d.guests.length, 2); assert.deepEqual(d.totals, { registered: 2, present: 0, pictures: 1 });
  ok('empty q -> recent list + totals');

  assert.ok(d.stamp); let stamp = d.stamp;
  r = await call('/api/pulse?since=' + encodeURIComponent(stamp), { cookie }); let p = await r.json();
  assert.equal(r.status, 200); assert.deepEqual(p, { same: true });
  r = await call('/api/pulse?since=' + encodeURIComponent(stamp));
  assert.equal(r.status, 401);
  await db().execute({ sql: 'UPDATE rsvps SET present_at = datetime(\'now\') WHERE id = 2' });
  r = await call('/api/pulse?since=' + encodeURIComponent(stamp), { cookie }); p = await r.json();
  assert.notEqual(p.stamp, stamp); assert.equal(p.totals.present, 1);
  await db().execute({ sql: 'UPDATE rsvps SET present_at = NULL WHERE id = 2' });
  r = await call('/api/pulse?since=' + encodeURIComponent(stamp), { cookie }); p = await r.json();
  assert.deepEqual(p, { same: true });
  ok('pulse: same stamp -> {same}, a check-in changes it, needs sign-in');

  {
    const { default: sharp } = await import('sharp');
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#c99a3e' } }).jpeg({ quality: 95 }).toBuffer();
    await db().batch([
      { sql: 'INSERT INTO rsvp_photos (rsvp_id, mime, data) VALUES (2, ?, ?)', args: ['image/jpeg', big] },
      { sql: "UPDATE rsvps SET photo_url = 'db' WHERE id = 2" },
    ], 'write');
    r = await call('/api/guests?q=2', { cookie }); const g2 = (await r.json()).guests[0];
    assert.match(g2.thumb_url, /^\/api\/thumb\?id=2&v=/); assert.match(g2.photo_url, /^\/api\/photo\?id=2&v=/);
    const firstUrls = [g2.photo_url, g2.thumb_url];
    // same RSVP number reused by a new couple (made at a different time) -> different picture URLs
    await db().execute("UPDATE rsvps SET created_at = '2030-01-01 00:00:00' WHERE id = 2");
    r = await call('/api/guests?q=2', { cookie }); const g3 = (await r.json()).guests[0];
    assert.notEqual(g3.photo_url, firstUrls[0]); assert.notEqual(g3.thumb_url, firstUrls[1]);
    ok('reused RSVP number gets new photo/thumb URLs (no stale cached picture)');
    r = await call(g2.thumb_url); assert.equal(r.status, 401);
    r = await call(g2.thumb_url, { cookie });
    assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/webp');
    const tb = Buffer.from(await r.arrayBuffer());
    assert.ok(tb.length < 30000 && tb.length < big.length / 5, `thumb ${tb.length} vs original ${big.length}`);
    const meta = await sharp(tb).metadata(); assert.equal(meta.width, 240);
    assert.equal((await db().execute('SELECT COUNT(*) AS n FROM rsvp_thumbs')).rows[0].n, 1);
    r = await call(g2.thumb_url, { cookie }); assert.equal(r.status, 200);
    r = await call('/api/photo?id=2', { cookie }); assert.equal(Buffer.from(await r.arrayBuffer()).length, big.length);
    await db().batch(['DELETE FROM rsvp_photos WHERE rsvp_id = 2', "UPDATE rsvps SET photo_url = NULL WHERE id = 2", 'DELETE FROM rsvp_thumbs'], 'write');
    ok('thumb: small 240px WebP made once and stored; full photo untouched; needs sign-in');
  }

  r = await call('/api/guests?q=' + encodeURIComponent('  MARIA '), { cookie });
  d = await r.json();
  assert.equal(d.guests.length, 1); assert.equal(d.guests[0].husband, 'Juan Dela Cruz'); assert.equal(d.guests[0].has_photo, true);
  assert.equal(d.guests[0].photo_url, 'https://abc123.public.blob.vercel-storage.com/juan.jpg');
  const juan = d.guests[0].id;
  ok("search finds by wife's name (case-insensitive), has_photo true");

  r = await call('/api/photos');
  assert.equal(r.status, 401); ok('photos without cookie -> 401');
  await db().execute({ sql: 'INSERT INTO rsvps (husband, wife, search, photo_url, created_at) VALUES (?, ?, ?, ?, ?)', args: ['Jose Rizal', 'Josephine Bracken', 'jose rizal josephine bracken', 'https://abc123.public.blob.vercel-storage.com/jose.png', '2099-01-01 00:00:00'] });
  await db().execute({ sql: 'INSERT INTO rsvps (husband, wife, search, photo_url) VALUES (?, ?, ?, ?)', args: ['Evil', 'Url', 'evil url', 'javascript:alert(1)'] });
  r = await call('/api/photos', { cookie }); d = await r.json();
  assert.equal(r.status, 200); assert.equal(d.count, 2);
  assert.deepEqual(d.photos.map((p) => p.husband), ['Jose Rizal', 'Juan Dela Cruz']);
  assert.deepEqual(Object.keys(d.photos[0]).sort(), ['created_at', 'husband', 'id', 'photo_url', 'thumb_url', 'wife']);
  ok('photos lists only couples with a (Blob) photo, newest first');
  await db().execute("DELETE FROM rsvps WHERE husband IN ('Jose Rizal', 'Evil')");

  r = await call('/api/guests?q=_', { cookie }); d = await r.json();
  assert.equal(d.guests.length, 1); assert.equal(d.guests[0].husband, 'Pedro Santos');
  r = await call('/api/guests?q=%25', { cookie }); d = await r.json();
  assert.equal(d.guests.length, 0);
  ok('% and _ are escaped as literals');

  r = await call('/api/present', { method: 'POST', cookie, body: { id: juan, present: true } });
  d = await r.json();
  assert.equal(r.status, 200); assert.match(d.guest.present_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/); assert.equal(d.totals.present, 1);
  ok('present true sets present_at');

  const first = d.guest.present_at;
  await new Promise((r2) => setTimeout(r2, 1100));
  r = await call('/api/present', { method: 'POST', cookie, body: { id: juan, present: true } });
  d = await r.json();
  assert.equal(d.guest.present_at, first); assert.equal(d.totals.present, 1);
  ok('checking in twice keeps the first time');

  const sig = (id) => crypto.createHmac('sha256', 'smoke-qr-secret').update(String(id)).digest('base64url').slice(0, 12);
  const at0 = (await db().execute({ sql: 'SELECT created_at FROM rsvps WHERE id = ?', args: [juan] })).rows[0].created_at;
  r = await call('/api/scan', { method: 'POST', cookie, body: { code: `BN2.${juan}.${crypto.createHmac('sha256', 'smoke-qr-secret').update(`${juan}|${at0}`).digest('base64url').slice(0, 12)}` } });
  d = await r.json();
  assert.equal(r.status, 200); assert.equal(d.guest.id, juan); assert.equal(d.guest.present_at, first); assert.equal(d.guest.solo, false);
  r = await call('/api/scan', { method: 'POST', cookie, body: { code: '#' + String(juan).padStart(4, '0') } });
  assert.equal(r.status, 200);
  r = await call('/api/scan', { method: 'POST', cookie, body: { code: `BN1.${juan}.${sig(juan + 1)}` } });
  assert.equal(r.status, 400);
  r = await call('/api/scan', { method: 'POST', cookie, body: { code: 'https://evil.example' } });
  assert.equal(r.status, 400);
  r = await call('/api/scan', { method: 'POST', cookie, body: { code: '999999' } });
  assert.equal(r.status, 404);
  r = await call('/api/scan', { method: 'POST', body: { code: '1' } });
  assert.equal(r.status, 401);
  ok('scan: signed token, typed number, forged/unknown/unauthenticated rejected');

  {
    // BN2: tied to the RSVP's creation time
    const row = (await db().execute({ sql: 'SELECT created_at FROM rsvps WHERE id = ?', args: [juan] })).rows[0];
    const sig2 = (id, at) => crypto.createHmac('sha256', 'smoke-qr-secret').update(`${id}|${at}`).digest('base64url').slice(0, 12);
    r = await call('/api/scan', { method: 'POST', cookie, body: { code: `BN2.${juan}.${sig2(juan, row.created_at)}` } });
    assert.equal(r.status, 200); assert.equal((await r.json()).guest.id, juan);
    r = await call('/api/scan', { method: 'POST', cookie, body: { code: `BN2.${juan}.${sig2(juan, '2020-01-01 00:00:00')}` } });
    assert.equal(r.status, 400);
    ok('scan BN2: ticket for this RSVP accepted; ticket from an earlier RSVP with the same number refused');
    await db().execute({ sql: "UPDATE rsvps SET created_at = '2026-12-03 10:00:00' WHERE id = ?", args: [juan] });
    r = await call('/api/scan', { method: 'POST', cookie, body: { code: `BN1.${juan}.${sig(juan)}` } });
    assert.equal(r.status, 400, 'RSVP made after the switch: old-format ticket refused');
    await db().execute({ sql: "UPDATE rsvps SET created_at = '2026-12-01 10:00:00' WHERE id = ?", args: [juan] });
    r = await call('/api/scan', { method: 'POST', cookie, body: { code: `BN1.${juan}.${sig(juan)}` } });
    assert.equal(r.status, 200, 'guest registered before the switch: their ticket still works');
    r = await call('/api/scan', { method: 'POST', cookie, body: { code: `BN1.${juan}.${sig(juan + 1)}` } });
    assert.equal(r.status, 400, 'forged old-format ticket refused');
    await db().execute({ sql: 'UPDATE rsvps SET created_at = ? WHERE id = ?', args: [row.created_at, juan] });
    ok('scan BN1: works for guests registered before the switch, refused for anyone newer or forged');
  }

  r = await call('/api/present', { method: 'POST', cookie, body: { id: juan, present: false } });
  d = await r.json();
  assert.equal(r.status, 200); assert.equal(d.guest.present_at, null); assert.equal(d.totals.present, 0);
  ok('present false clears present_at');

  for (const body of [{ id: 'abc', present: true }, { id: 1.5, present: true }, { id: -1, present: true }, { id: juan, present: 'yes' }, {}]) {
    r = await call('/api/present', { method: 'POST', cookie, body });
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  ok('bad id / bad present -> 400');

  // picture status + auto-delete
  {
    const pedro = (await db().execute("SELECT id FROM rsvps WHERE husband = 'Pedro Santos'")).rows[0].id;
    r = await call('/api/picture', { method: 'POST', cookie, body: { id: Number(pedro), action: 'received' } }); d = await r.json();
    assert.equal(r.status, 200); assert.equal(d.guest.photo_received, true); assert.equal(d.totals.pictures, 2);
    r = await call('/api/picture', { method: 'POST', cookie, body: { id: Number(pedro), action: 'unreceived' } }); d = await r.json();
    assert.equal(d.guest.photo_received, false); assert.equal(d.totals.pictures, 1);
    r = await call('/api/picture', { method: 'POST', cookie, body: { id: Number(pedro), action: 'nope' } });
    assert.equal(r.status, 400);
    ok('staff can mark / unmark a picture as received');

    const ins = await db().execute("INSERT INTO rsvps (husband, wife, search, photo_url) VALUES ('Pic', 'Saver', 'pic saver', 'db') RETURNING id");
    const pid = Number(ins.rows[0].id);
    await db().execute({ sql: "INSERT INTO rsvp_photos (rsvp_id, mime, data) VALUES (?, 'image/jpeg', ?)", args: [pid, new Uint8Array([255, 216, 255, 1, 2, 3])] });
    r = await call('/api/photo?id=' + pid, { cookie });
    assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/jpeg');
    r = await call('/api/settings', { cookie }); d = await r.json();
    assert.equal(d.autoDelete, false); assert.equal(d.stored.count, 1);
    r = await call('/api/picture', { method: 'POST', cookie, body: { id: pid, action: 'saved' } }); d = await r.json();
    assert.equal(d.deleted, false); assert.equal(d.guest.has_photo, true);
    ok('saving with auto-delete off keeps the picture');
    r = await call('/api/settings', { method: 'POST', cookie, body: { autoDelete: true } }); d = await r.json();
    assert.equal(d.autoDelete, true);
    r = await call('/api/picture', { method: 'POST', cookie, body: { id: pid, action: 'saved' } }); d = await r.json();
    assert.equal(d.deleted, true); assert.equal(d.guest.has_photo, false); assert.equal(d.guest.photo_received, true);
    assert.equal((await db().execute('SELECT COUNT(*) n FROM rsvp_photos')).rows[0].n, 0);
    ok('auto-delete removes the picture but keeps "picture received"');
    await db().execute({ sql: 'DELETE FROM rsvps WHERE id = ?', args: [pid] });
  }

  r = await call('/api/remove', { method: 'POST', body: { id: juan } });
  assert.equal(r.status, 401); ok('remove without login -> 401');
  r = await call('/api/remove', { method: 'POST', cookie, body: { id: 'x' } });
  assert.equal(r.status, 400); ok('remove bad id -> 400');
  {
    const extra = await db().execute({ sql: "INSERT INTO rsvps (husband, wife, search) VALUES ('Del', 'Me', 'del me') RETURNING id" });
    const delId = Number(extra.rows[0].id);
    r = await call('/api/remove', { method: 'POST', cookie, body: { id: delId } });
    assert.equal(r.status, 400);
    r = await call('/api/remove', { method: 'POST', cookie, body: { id: delId, pin: '0000' } });
    assert.equal(r.status, 403);
    assert.equal((await db().execute({ sql: 'SELECT COUNT(*) AS n FROM rsvps WHERE id = ?', args: [delId] })).rows[0].n, 1);
    ok('remove without PIN -> 400; wrong PIN -> 403 (stays signed in) and nothing deleted');
    r = await call('/api/remove', { method: 'POST', cookie, body: { id: delId, pin: '2468' } });
    d = await r.json();
    assert.equal(r.status, 200); assert.equal(d.ok, true);
    assert.equal((await db().execute({ sql: 'SELECT COUNT(*) AS n FROM rsvps WHERE id = ?', args: [delId] })).rows[0].n, 0);
    r = await call('/api/remove', { method: 'POST', cookie, body: { id: delId, pin: '2468' } });
    assert.equal(r.status, 404);
    ok('remove deletes the row; removing again -> 404');
    const next = Number((await db().execute("INSERT INTO rsvps (husband, wife, search) VALUES ('New', 'Couple', 'new couple') RETURNING id")).rows[0].id);
    assert.ok(next > delId, 'removed number is not reused while others remain');
    await db().execute({ sql: 'DELETE FROM rsvps WHERE id = ?', args: [next] });
    ok('numbers are not reused while other RSVPs remain');
  }

  r = await call('/api/present', { method: 'POST', cookie, body: { id: 99999, present: true } });
  assert.equal(r.status, 404); ok('unknown id -> 404');

  r = await call('/api/present', { method: 'POST', body: { id: juan, present: true } });
  assert.equal(r.status, 401); ok('present without cookie -> 401');

  r = await call('/api/logout', { method: 'POST', cookie });
  assert.match(r.headers.get('set-cookie'), /Max-Age=0/); assert.equal(r.headers.get('clear-site-data'), '"cache"');
  ok('logout clears cookie and cached pictures');

  // changing the staff PIN signs every phone out (old cookies stop working)
  r = await call('/api/guests', { cookie }); assert.equal(r.status, 200);
  process.env.STAFF_PIN = '1357';
  r = await call('/api/guests', { cookie }); assert.equal(r.status, 401);
  process.env.STAFF_PIN = '2468';
  ok('changing STAFF_PIN invalidates existing sessions');

  const secret = process.env.SESSION_SECRET; delete process.env.SESSION_SECRET;
  r = await call('/api/guests', { cookie }); d = await r.json();
  assert.equal(r.status, 500); assert.ok(d.error); assert.doesNotMatch(JSON.stringify(d), /SESSION_SECRET|STAFF_PIN|TURSO/); assert.ok(!JSON.stringify(d).includes('at '));
  process.env.SESSION_SECRET = secret;
  ok('missing env var -> generic 500 JSON (variable name only in the server log)');

  // lockout: use a distinct fake IP; 1s delay per failure, so this takes ~10s
  const t0 = Date.now();
  for (let i = 0; i < 10; i++) {
    r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9' }, body: '{"pin":"nope"}' });
    assert.equal(r.status, 401);
  }
  assert.ok(Date.now() - t0 >= 9500, 'each failure delayed ~1s');
  r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9' }, body: '{"pin":"2468"}' });
  assert.equal(r.status, 429); assert.ok(r.headers.get('retry-after'));
  ok('1s delay per failure; 10 failures -> 429 lockout even with right PIN');

  // guesses sent all at once are counted before the PIN is compared (no race past the limit)
  const burst = await Promise.all(Array.from({ length: 30 }, (_, i) => fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Real-IP': '198.51.100.7', 'X-Forwarded-For': `10.1.${i}.1` }, body: JSON.stringify({ pin: i === 29 ? '2468' : 'x' + i }) })));
  const codes = burst.map((x) => x.status);
  assert.equal(codes.filter((c) => c === 401).length, 10, `only 10 guesses evaluated: ${codes}`);
  assert.equal(codes.filter((c) => c === 429).length, 20); assert.ok(!codes.includes(200));
  ok('30 parallel guesses: only 10 checked, the rest 429 (spoofed X-Forwarded-For ignored when X-Real-IP is set)');
  r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Real-IP': '198.51.100.8' }, body: '{"pin":"2468"}' });
  assert.equal(r.status, 200); ok('other networks can still sign in');

  r = await call('/'); const html = await r.text();
  assert.equal(r.status, 200); assert.ok(html.includes('name="robots" content="noindex'));
  assert.ok(!/<script>(?!<)|\son[a-z]+=/i.test(html.replace(/<script src[^>]*><\/script>/g, '')));
  ok('index.html served, noindex, no inline scripts/handlers');

  console.log(`\nAll ${passed} checks passed.`);
} catch (e) {
  console.error('FAIL:', e.message);
  process.exitCode = 1;
} finally {
  server.close();
  db().close();
  fs.rmSync(dbFile, { force: true });
}
