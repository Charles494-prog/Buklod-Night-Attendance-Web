import { handle, requireMethod, requireAuth, ensureSchema, db, totals, safePhoto, send, HttpError } from './_lib.js';

export default handle(async (req, res) => {
  requireMethod(req, 'GET');
  requireAuth(req);
  await ensureSchema();
  let q = req.query?.q;
  if (q === undefined) q = new URL(req.url || '/', 'http://x').searchParams.get('q') ?? '';
  if (Array.isArray(q) || typeof q !== 'string') throw new HttpError(400, 'Invalid search.');
  q = q.trim().toLowerCase().replace(/\s+/g, ' ');
  if (q.length > 100) throw new HttpError(400, 'Search is too long.');

  const cols = 'id, husband, wife, present_at, photo_url';
  // a guest's RSVP number (e.g. "42" or "#0042") finds them directly
  const idMatch = /^#?0*(\d{1,9})$/.exec(q);
  const r = idMatch
    ? await db().execute({ sql: `SELECT ${cols} FROM rsvps WHERE id = ?`, args: [Number(idMatch[1])] })
    : q
    ? await db().execute({
        sql: `SELECT ${cols} FROM rsvps WHERE search LIKE ? ESCAPE '\\' ORDER BY husband COLLATE NOCASE LIMIT 50`,
        args: [`%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`],
      })
    : await db().execute(`SELECT ${cols} FROM rsvps ORDER BY id DESC LIMIT 50`);

  const guests = r.rows.map((g) => ({
    id: Number(g.id),
    husband: g.husband,
    wife: g.wife,
    present_at: g.present_at ?? null,
    photo_url: safePhoto(g.photo_url, g.id),
    has_photo: Boolean(safePhoto(g.photo_url, g.id)),
  }));
  send(res, 200, { guests, totals: await totals() });
});
