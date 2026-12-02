// Permanently removes a couple's RSVP (and their wedding picture, if this project has Blob access).
import { handle, requireMethod, requireAuth, readJson, ensureSchema, db, totals, send, HttpError } from './_lib.js';

export default handle(async (req, res) => {
  requireMethod(req, 'POST');
  requireAuth(req);
  const { id } = (await readJson(req)) || {};
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, 'Invalid guest id.');
  await ensureSchema();
  const r = await db().execute({ sql: 'DELETE FROM rsvps WHERE id = ? RETURNING photo_url', args: [id] });
  if (!r.rows.length) throw new HttpError(404, 'Couple not found.');

  let photoRemoved = false;
  const url = r.rows[0].photo_url;
  if (url === 'db') { await db().execute({ sql: 'DELETE FROM rsvp_photos WHERE rsvp_id = ?', args: [id] }); photoRemoved = true; }
  if (url && url !== 'db' && process.env.BLOB_READ_WRITE_TOKEN) {
    try { const { del } = await import('@vercel/blob'); await del(String(url)); photoRemoved = true; }
    catch (e) { console.error(JSON.stringify({ at: 'api/remove', error: 'photo delete failed', message: e.message })); }
  }
  // when the list is empty again (e.g. after test entries), numbering restarts at #0001
  const left = await db().execute('SELECT COUNT(*) AS n FROM rsvps');
  if (Number(left.rows[0].n) === 0) await db().execute("DELETE FROM sqlite_sequence WHERE name = 'rsvps'");
  console.log(JSON.stringify({ at: 'api/remove', id, photoRemoved })); // audit trail in Vercel logs
  send(res, 200, { ok: true, photoRemoved, hadPhoto: Boolean(url), totals: await totals() });
});
