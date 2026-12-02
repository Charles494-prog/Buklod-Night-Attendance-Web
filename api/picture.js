import { handle, requireMethod, requireAuth, readJson, ensureSchema, db, totals, send, HttpError, GUEST_COLS, guestJson, getSetting } from './_lib.js';

// Staff changes a couple's wedding-picture status.
//   action "received"   – staff got the picture some other way (Messenger, USB…)
//   action "unreceived" – undo that mark (an uploaded picture still counts)
//   action "saved"      – staff downloaded the picture; if auto-delete is on, it is
//                         removed from the database but the couple stays marked as received
export default handle(async (req, res) => {
  requireMethod(req, 'POST');
  requireAuth(req);
  const { id, action } = (await readJson(req)) || {};
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, 'Invalid guest id.');
  if (!['received', 'unreceived', 'saved'].includes(action)) throw new HttpError(400, 'Invalid action.');
  await ensureSchema();
  const c = db();
  let deleted = false;
  if (action === 'received' || action === 'saved') {
    await c.execute({ sql: "UPDATE rsvps SET photo_received_at = COALESCE(photo_received_at, datetime('now')) WHERE id = ?", args: [id] });
  }
  if (action === 'unreceived') {
    await c.execute({ sql: 'UPDATE rsvps SET photo_received_at = NULL WHERE id = ?', args: [id] });
  }
  if (action === 'saved' && (await getSetting('autoDelete', false))) {
    const r = await c.batch([
      { sql: 'DELETE FROM rsvp_photos WHERE rsvp_id = ?', args: [id] },
      { sql: "UPDATE rsvps SET photo_url = NULL WHERE id = ? AND photo_url = 'db'", args: [id] },
      { sql: 'DELETE FROM rsvp_thumbs WHERE rsvp_id = ?', args: [id] },
    ], 'write');
    deleted = r[0].rowsAffected > 0;
  }
  const g = await c.execute({ sql: `SELECT ${GUEST_COLS} FROM rsvps WHERE id = ?`, args: [id] });
  if (!g.rows.length) throw new HttpError(404, 'Couple not found.');
  send(res, 200, { guest: guestJson(g.rows[0]), deleted, totals: await totals() });
});
