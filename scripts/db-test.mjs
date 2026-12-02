// Database tests (not deployed). Run: npm run test:db
// Both sites against ONE throwaway local database, the way they share Turso in production:
// the invitation site (../Buklod-Night-Invitation) writes RSVPs + pictures, this site reads,
// checks in, scans and removes. Never touches the live database.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const invite = path.resolve(root, '..', 'Buklod-Night-Invitation');
const dbFile = path.join(root, 'db-test.db');
fs.rmSync(dbFile, { force: true });
process.env.TURSO_DATABASE_URL = 'file:' + dbFile;
process.env.STAFF_PIN = '1914';
process.env.SESSION_SECRET = 'db-test-secret-0123456789abcdef';
process.env.RSVP_QR_SECRET = 'db-test-qr';

const lib = await import(path.join(root, 'api', '_lib.js'));
const api = {};
for (const n of ['guests', 'present', 'scan', 'remove', 'picture', 'photo', 'thumb', 'pulse', 'photos']) {
  api[n] = (await import(path.join(root, 'api', n + '.js'))).default;
}
const cookie = `${lib.COOKIE}=${lib.makeToken()}`;

// call a Vercel-style handler in-process
function run(handler, { method = 'GET', url = '/', body, auth = true, ip = '10.0.0.1' } = {}) {
  return new Promise((resolve) => {
    const chunks = [];
    const headers = {};
    const req = { method, url, body, headers: { cookie: auth ? cookie : '', 'x-forwarded-for': ip }, query: Object.fromEntries(new URL(url, 'http://x').searchParams) };
    const res = {
      statusCode: 200,
      setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
      end: (b) => {
        if (b) chunks.push(Buffer.from(b));
        const buf = Buffer.concat(chunks);
        let json; try { json = JSON.parse(buf.toString()); } catch { json = undefined; }
        resolve({ status: res.statusCode, headers, buf, json });
      },
    };
    handler(req, res);
  });
}
const get = (n, qs = '') => run(api[n], { url: `/api/${n}${qs}` });
const post = (n, body, o = {}) => run(api[n], { method: 'POST', url: `/api/${n}`, body, ...o });

// the real invitation-site RSVP endpoint, if that repo is next to this one
let rsvp = null;
if (fs.existsSync(path.join(invite, 'api', 'rsvp.js'))) rsvp = (await import(path.join(invite, 'api', 'rsvp.js'))).default;
let ipN = 0;
async function register(husband, wife, photoBuf) {
  const body = { husband, wife, consent: true, ...(photoBuf ? { photo: { type: 'image/jpeg', data: photoBuf.toString('base64') } } : {}) };
  if (rsvp) {
    const r = await run(rsvp, { method: 'POST', url: '/api/rsvp', body, ip: `10.9.${++ipN}.1` });
    assert.ok(r.status === 201 || r.status === 200, `rsvp ${r.status} ${JSON.stringify(r.json)}`);
    return r.json; // { id, qr }
  }
  // fallback: same SQL the invitation site runs
  await lib.ensureSchema();
  const ins = await lib.db().execute({ sql: "INSERT INTO rsvps (husband, wife, search, consent_at) VALUES (?, ?, ?, datetime('now')) RETURNING id, created_at", args: [husband, wife, `${husband} ${wife}`.toLowerCase()] });
  const id = Number(ins.rows[0].id);
  if (photoBuf) await lib.db().batch([
    { sql: 'INSERT OR REPLACE INTO rsvp_photos (rsvp_id, mime, data) VALUES (?, ?, ?)', args: [id, 'image/jpeg', photoBuf] },
    { sql: "UPDATE rsvps SET photo_url = 'db' WHERE id = ?", args: [id] },
  ], 'write');
  const sig = crypto.createHmac('sha256', 'db-test-qr').update(`${id}|${ins.rows[0].created_at}`).digest('base64url').slice(0, 12);
  return { id, qr: `BN2.${id}.${sig}` };
}

const { default: sharp } = await import('sharp');
const jpeg = (color) => sharp({ create: { width: 1600, height: 1200, channels: 3, background: color } }).jpeg({ quality: 90 }).toBuffer();
const tick = () => new Promise((r) => setTimeout(r, 1100)); // created_at has 1-second resolution

let passed = 0;
const ok = (m) => { passed++; console.log('ok -', m); };

try {
  console.log(rsvp ? '(using the real invitation-site RSVP endpoint)' : '(invitation repo not found: using its SQL directly)');

  // ---------- 1. the exact bug: remove everyone, number restarts, new couple must NOT see old picture ----------
  const qrPic = await jpeg('#ffffff');   // the "SCAN ME" test picture
  const realPic = await jpeg('#aa3355'); // the guest's real wedding photo
  const a = await register('Test', 'Entry', qrPic);
  assert.equal(a.id, 1);
  let g = (await get('guests', '?q=1')).json.guests[0];
  const oldPhotoUrl = g.photo_url, oldThumbUrl = g.thumb_url;
  assert.equal((await get('thumb', `?id=1`)).status, 200); // preview made + stored
  ok('first RSVP is #0001 with picture + preview');

  let r = await post('remove', { id: 1, pin: '1914' });
  assert.equal(r.status, 200);
  const left = await lib.db().batch(['SELECT COUNT(*) n FROM rsvps', 'SELECT COUNT(*) n FROM rsvp_photos', 'SELECT COUNT(*) n FROM rsvp_thumbs'], 'read');
  assert.deepEqual(left.map((x) => Number(x.rows[0].n)), [0, 0, 0]);
  ok('removing the last RSVP leaves no rows, pictures or previews behind');

  await tick();
  const b = await register('Ramir De Leon', 'Annabelle De Leon', realPic);
  assert.equal(b.id, 1, 'numbering restarted at #0001');
  g = (await get('guests', '?q=1')).json.guests[0];
  assert.notEqual(g.photo_url, oldPhotoUrl, 'picture URL changed, so no phone can show its cached old picture');
  assert.notEqual(g.thumb_url, oldThumbUrl);
  r = await get('photo', `?id=1`);
  assert.ok(r.buf.equals(realPic), 'the stored picture is the new couple\'s');
  const th = await get('thumb', '?id=1');
  const px = (await sharp(th.buf).raw().toBuffer())[0];
  assert.ok(px > 120 && px < 210, `preview is of the NEW picture (red ${px}), not the old white one`);
  ok('empty system restarts at #0001; new couple gets new picture URLs and their own picture + preview');

  // ---------- 2. old QR tickets ----------
  r = await post('scan', { code: a.qr });
  assert.equal(r.status, 400, 'removed couple\'s QR refused');
  assert.match(r.json.error, /removed RSVP/);
  r = await post('scan', { code: b.qr });
  assert.equal(r.status, 200); assert.equal(r.json.guest.husband, 'Ramir De Leon');
  ok('removed couple\'s QR ticket no longer works, even though #0001 exists again; new ticket works');

  // ---------- 3. numbers are not reused while others remain ----------
  const c = await register('Pedro', 'Ana', null);
  const d = await register('Jose', 'Rosa', null);
  assert.deepEqual([c.id, d.id], [2, 3]);
  assert.equal((await post('remove', { id: 2, pin: '1914' })).status, 200);
  const e = await register('Mario', 'Luz', null);
  assert.equal(e.id, 4, 'removed #0002 is not handed out again');
  r = await post('scan', { code: c.qr }); assert.equal(r.status, 404);
  ok('while others remain, removed numbers are skipped and their tickets find nobody');

  // ---------- 4. PIN on remove ----------
  r = await post('remove', { id: 3 });
  assert.equal(r.status, 400);
  r = await post('remove', { id: 3, pin: '0000' });
  assert.equal(r.status, 403);
  assert.equal(Number((await lib.db().execute('SELECT COUNT(*) n FROM rsvps WHERE id = 3')).rows[0].n), 1);
  r = await post('remove', { id: 3, pin: '1914' }, { auth: false });
  assert.equal(r.status, 401);
  ok('remove needs sign-in AND the staff PIN; wrong PIN deletes nothing');

  // ---------- 5. check-ins ----------
  const both = await Promise.all([post('present', { id: 3, present: true }), post('present', { id: 3, present: true })]);
  assert.ok(both.every((x) => x.status === 200));
  assert.equal(both[0].json.guest.present_at, both[1].json.guest.present_at, 'two phones at once: one check-in time');
  assert.equal(Number((await lib.db().execute('SELECT COUNT(present_at) n FROM rsvps')).rows[0].n), 1);
  r = await post('present', { id: 3, present: false });
  assert.equal(r.json.guest.present_at, null);
  ok('two phones checking in the same couple at once -> one check-in; undo works');

  // ---------- 6. live updates (pulse) notice every kind of change ----------
  let stamp = (await get('pulse')).json.stamp;
  const changed = async (what) => {
    const p = (await get('pulse', '?since=' + encodeURIComponent(stamp))).json;
    assert.ok(!p.same, `pulse missed: ${what}`);
    stamp = p.stamp;
    assert.deepEqual((await get('pulse', '?since=' + encodeURIComponent(stamp))).json, { same: true });
  };
  await post('present', { id: 3, present: true }); await changed('check-in');
  await post('present', { id: 3, present: false }); await changed('undo');
  await post('picture', { id: 4, action: 'received' }); await changed('picture marked');
  await post('picture', { id: 4, action: 'unreceived' }); await changed('picture unmarked');
  await register('New', 'Couple', null); await changed('new registration');
  await post('remove', { id: 4, pin: '1914' }); await changed('removal');
  ok('pulse notices check-in, undo, picture marks, new RSVP and removal (and says "same" otherwise)');

  // ---------- 7. totals stay consistent ----------
  const t = (await get('guests')).json.totals;
  const real = (await lib.db().execute('SELECT COUNT(*) n, COUNT(present_at) p FROM rsvps')).rows[0];
  assert.equal(t.registered, Number(real.n)); assert.equal(t.present, Number(real.p));
  ok('header totals match the database');

  // ---------- 7b. security regressions (pentest findings) ----------
  if (rsvp) {
    const victimPic = await jpeg('#3355aa');
    const v = await register('Victor Cruz', 'Vina Cruz', victimPic);
    // someone who only knows the names: no ticket, no number, and the picture is not swapped
    const evil = await run(rsvp, { method: 'POST', url: '/api/rsvp', ip: '10.66.6.6', body: { husband: 'victor  CRUZ', wife: 'vina cruz', consent: true, photo: { type: 'image/jpeg', data: (await jpeg('#000000')).toString('base64') } } });
    assert.equal(evil.status, 200); assert.ok(evil.json.already);
    assert.equal(evil.json.qr, undefined); assert.equal(evil.json.id, undefined);
    assert.ok((await get('photo', `?id=${v.id}`)).buf.equals(victimPic), 'victim picture unchanged');
    ok('repeat RSVP by names only: no QR/number handed out, stored picture not replaced');
  }
  // remove PIN: parallel guesses are counted before the compare
  const burst = await Promise.all(Array.from({ length: 12 }, () => post('remove', { id: 3, pin: '0000' }, { ip: '10.77.7.7' })));
  assert.equal(burst.filter((x) => x.status === 403).length, 5, burst.map((x) => x.status).join());
  assert.equal(burst.filter((x) => x.status === 429).length, 7);
  assert.equal((await post('remove', { id: 3, pin: '1914' }, { ip: '10.77.7.7' })).status, 429, 'locked even with the right PIN');
  ok('12 parallel wrong remove PINs: only 5 checked, rest 429 (shared DB counter)');
  // no QR secret: signed tickets are refused instead of trusted
  const qrSecret = process.env.RSVP_QR_SECRET; delete process.env.RSVP_QR_SECRET;
  r = await post('scan', { code: 'BN2.3.AAAAAAAAAAAA' });
  assert.equal(r.status, 500); assert.doesNotMatch(JSON.stringify(r.json), /RSVP_QR_SECRET/);
  assert.equal((await post('scan', { code: '3' })).status, 200, 'typed numbers still work');
  process.env.RSVP_QR_SECRET = qrSecret;
  ok('without RSVP_QR_SECRET a forged BN2 ticket is refused (typed numbers still work)');

  // ---------- 8. schema upgrade on an old database ----------
  const old = path.join(root, 'db-test-old.db');
  fs.rmSync(old, { force: true });
  const { createClient } = await import('@libsql/client');
  const oc = createClient({ url: 'file:' + old });
  await oc.execute("CREATE TABLE rsvps (id INTEGER PRIMARY KEY AUTOINCREMENT, husband TEXT NOT NULL, wife TEXT NOT NULL, search TEXT NOT NULL, photo_url TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), present_at TEXT)");
  await oc.execute("INSERT INTO rsvps (husband, wife, search) VALUES ('Old', 'Row', 'old row')");
  oc.close();
  const fresh = await import(path.join(root, 'api', '_lib.js') + '?old'); // separate module instance
  process.env.TURSO_DATABASE_URL = 'file:' + old;
  await fresh.ensureSchema();
  await fresh.ensureSchema();
  const cols = (await fresh.db().execute('PRAGMA table_info(rsvps)')).rows.map((x) => x.name);
  for (const col of ['consent_at', 'photo_received_at', 'solo']) assert.ok(cols.includes(col), col);
  assert.equal(Number((await fresh.db().execute('SELECT COUNT(*) n FROM rsvps')).rows[0].n), 1, 'existing RSVPs kept');
  fresh.db().close();
  fs.rmSync(old, { force: true });
  process.env.TURSO_DATABASE_URL = 'file:' + dbFile;
  ok('an older database is upgraded in place without losing RSVPs (and running it twice is safe)');

  console.log(`\nAll ${passed} database checks passed.`);
} catch (err) {
  console.error('FAIL:', err.message);
  process.exitCode = 1;
} finally {
  lib.db().close();
  fs.rmSync(dbFile, { force: true });
}
