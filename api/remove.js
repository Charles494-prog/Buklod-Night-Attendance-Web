// Permanently removes a couple's RSVP (and their wedding picture, if this project has Blob access).
import { handle, requireMethod, requireAuth, readJson, ensureSchema, db, totals, send, HttpError, env, safeEqual, clientIp, pinAttempt, pinOk } from './_lib.js';

// Removing is permanent, so the staff PIN is asked again (a phone left signed in is not enough).
// Wrong PIN -> 403 (not 401, which would sign the phone out). Attempts are counted in the shared
// database before the PIN is compared (see pinAttempt): 5 per phone/network per 10 minutes.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default handle(async (req, res) => {
  requireMethod(req, 'POST');
  requireAuth(req);
  const { id, pin } = (await readJson(req)) || {};
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, 'Invalid guest id.');
  if (typeof pin !== 'string' || !pin || pin.length > 100) throw new HttpError(400, 'Enter the staff PIN to remove a record.');
  const key = 'remove:' + clientIp(req);
  await pinAttempt(res, [[key, 5, 'Too many wrong PINs. Please wait 10 minutes.']]);
  if (!safeEqual(pin, env('STAFF_PIN'))) {
    await sleep(1000);
    console.log(JSON.stringify({ at: 'api/remove', id, msg: 'wrong PIN' }));
    throw new HttpError(403, 'That PIN is not right. The record was not removed.');
  }
  await pinOk(key);
  await ensureSchema();
  const r = await db().execute({ sql: 'DELETE FROM rsvps WHERE id = ? RETURNING photo_url', args: [id] });
  // never leave a picture behind that a future RSVP with the same number could inherit
  await db().execute({ sql: 'DELETE FROM rsvp_photos WHERE rsvp_id = ?', args: [id] });
  if (!r.rows.length) throw new HttpError(404, 'Couple not found.');

  await db().execute({ sql: 'DELETE FROM rsvp_thumbs WHERE rsvp_id = ?', args: [id] });
  let photoRemoved = false;
  const url = r.rows[0].photo_url;
  if (url === 'db') { await db().execute({ sql: 'DELETE FROM rsvp_photos WHERE rsvp_id = ?', args: [id] }); photoRemoved = true; }
  if (url && url !== 'db' && process.env.BLOB_READ_WRITE_TOKEN) {
    try { const { del } = await import('@vercel/blob'); await del(String(url)); photoRemoved = true; }
    catch (e) { console.error(JSON.stringify({ at: 'api/remove', error: 'photo delete failed', message: e.message })); }
  }
  // nobody left (e.g. test entries cleared): numbering starts again at #0001.
  // Photo/preview links carry the RSVP's creation time, so a reused number never shows an old cached picture.
  const left = await db().execute('SELECT COUNT(*) AS n FROM rsvps');
  if (Number(left.rows[0].n) === 0) await db().batch(["DELETE FROM sqlite_sequence WHERE name = 'rsvps'", 'DELETE FROM rsvp_photos', 'DELETE FROM rsvp_thumbs'], 'write');
  console.log(JSON.stringify({ at: 'api/remove', id, photoRemoved })); // audit trail in Vercel logs
  send(res, 200, { ok: true, photoRemoved, hadPhoto: Boolean(url), totals: await totals() });
});
