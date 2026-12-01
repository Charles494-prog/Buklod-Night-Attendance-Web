import { handle, requireMethod, requireAuth, readJson, ensureSchema, db, totals, safePhoto, send, HttpError } from './_lib.js';

export default handle(async (req, res) => {
  requireMethod(req, 'POST');
  requireAuth(req);
  const body = await readJson(req);
  const { id, present } = body || {};
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, 'Invalid guest id.');
  if (typeof present !== 'boolean') throw new HttpError(400, '"present" must be true or false.');
  await ensureSchema();
  const r = await db().execute({
    sql: `UPDATE rsvps SET present_at = ${present ? "datetime('now')" : 'NULL'} WHERE id = ?
          RETURNING id, husband, wife, present_at, photo_url`,
    args: [id],
  });
  if (!r.rows.length) throw new HttpError(404, 'Couple not found.');
  const g = r.rows[0];
  send(res, 200, {
    guest: { id: Number(g.id), husband: g.husband, wife: g.wife, present_at: g.present_at ?? null, photo_url: safePhoto(g.photo_url, g.id), has_photo: Boolean(safePhoto(g.photo_url, g.id)) },
    totals: await totals(),
  });
});
