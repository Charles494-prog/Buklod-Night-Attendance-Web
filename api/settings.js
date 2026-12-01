import { handle, requireAuth, readJson, ensureSchema, db, send, HttpError, getSetting } from './_lib.js';

// Staff settings. Currently: autoDelete – remove a picture from the database once a staff member has downloaded it.
export default handle(async (req, res) => {
  requireAuth(req);
  await ensureSchema();
  if (req.method === 'POST') {
    const { autoDelete } = (await readJson(req)) || {};
    if (typeof autoDelete !== 'boolean') throw new HttpError(400, '"autoDelete" must be true or false.');
    await db().execute({ sql: "INSERT INTO settings (key, value) VALUES ('autoDelete', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", args: [JSON.stringify(autoDelete)] });
  } else if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed.');
  const s = await db().execute("SELECT COUNT(*) AS n, COALESCE(SUM(length(data)), 0) AS bytes FROM rsvp_photos");
  send(res, 200, { autoDelete: await getSetting('autoDelete', false), stored: { count: Number(s.rows[0].n), bytes: Number(s.rows[0].bytes) } });
});
