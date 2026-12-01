import { handle, requireMethod, requireAuth, ensureSchema, db, HttpError } from './_lib.js';

// Serves a wedding picture stored in the database (staff only).
export default handle(async (req, res) => {
  requireMethod(req, 'GET');
  requireAuth(req);
  const id = Number(new URL(req.url, 'http://x').searchParams.get('id'));
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, 'Invalid id.');
  await ensureSchema();
  const r = await db().execute({ sql: 'SELECT mime, data FROM rsvp_photos WHERE rsvp_id = ?', args: [id] });
  if (!r.rows.length) throw new HttpError(404, 'No picture.');
  const buf = Buffer.from(r.rows[0].data);
  res.statusCode = 200;
  res.setHeader('Content-Type', String(r.rows[0].mime));
  res.setHeader('Content-Length', buf.length);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.end(buf);
});
