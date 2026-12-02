import { handle, requireMethod, requireAuth, ensureSchema, db, safePhoto, thumbUrl, send } from './_lib.js';

export default handle(async (req, res) => {
  requireMethod(req, 'GET');
  requireAuth(req);
  await ensureSchema();
  const r = await db().execute(
    "SELECT id, husband, wife, photo_url, created_at FROM rsvps WHERE photo_url IS NOT NULL AND photo_url <> '' ORDER BY created_at DESC, id DESC"
  );
  const photos = r.rows
    .map((p) => ({ id: Number(p.id), husband: p.husband, wife: p.wife, photo_url: safePhoto(p.photo_url, p.id, p.created_at), thumb_url: thumbUrl(p.photo_url, p.id, p.created_at), created_at: p.created_at }))
    .filter((p) => p.photo_url);
  send(res, 200, { photos, count: photos.length });
});
