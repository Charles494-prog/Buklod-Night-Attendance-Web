import { handle, requireMethod, requireAuth, readJson, ensureSchema, db, send, HttpError, GUEST_COLS, guestJson, parseTicket } from './_lib.js';

// Look up the guest behind a scanned QR (signed token) or a typed RSVP number.
// Check-in itself goes through /api/present, which keeps the first check-in time.
export default handle(async (req, res) => {
  requireMethod(req, 'POST');
  requireAuth(req);
  const body = await readJson(req);
  const ticket = parseTicket(body?.code);
  const id = ticket.id;
  await ensureSchema();
  const r = await db().execute({ sql: `SELECT ${GUEST_COLS} FROM rsvps WHERE id = ?`, args: [id] });
  if (!r.rows.length) throw new HttpError(404, 'No RSVP with that number.');
  ticket.check(r.rows[0]);
  send(res, 200, { guest: guestJson(r.rows[0]) });
});
