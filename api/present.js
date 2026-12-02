import { handle, requireMethod, requireAuth, readJson, ensureSchema, db, totals, send, HttpError, GUEST_COLS, guestJson } from './_lib.js';

export default handle(async (req, res) => {
  requireMethod(req, 'POST');
  requireAuth(req);
  const body = await readJson(req);
  const { id, present } = body || {};
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, 'Invalid guest id.');
  if (typeof present !== 'boolean') throw new HttpError(400, '"present" must be true or false.');
  await ensureSchema();
  const r = await db().execute({
    sql: `UPDATE rsvps SET present_at = ${present ? "COALESCE(present_at, datetime('now'))" : 'NULL'} WHERE id = ?
          RETURNING ${GUEST_COLS}`,
    args: [id],
  });
  if (!r.rows.length) throw new HttpError(404, 'Couple not found.');
  send(res, 200, {
    guest: guestJson(r.rows[0]),
    totals: await totals(),
  });
});
