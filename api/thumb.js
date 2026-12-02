import { handle, requireMethod, requireAuth, ensureSchema, db, safePhoto, HttpError } from './_lib.js';

// Small preview (240px WebP, usually 8–20 KB) of a couple's wedding picture for lists and
// the photo grid. The original stays full quality: tapping a picture or downloading it
// still uses the real file. Made once from the original, then stored and reused.
const SIZE = 240;

export default handle(async (req, res) => {
  requireMethod(req, 'GET');
  requireAuth(req);
  const id = Number(new URL(req.url, 'http://x').searchParams.get('id'));
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(400, 'Invalid id.');
  await ensureSchema();
  const r = await db().execute({
    sql: `SELECT r.photo_url, r.created_at, t.src, t.data,
            (SELECT length(data) FROM rsvp_photos WHERE rsvp_id = r.id) AS plen
          FROM rsvps r LEFT JOIN rsvp_thumbs t ON t.rsvp_id = r.id WHERE r.id = ?`,
    args: [id],
  });
  const row = r.rows[0];
  if (!row || !safePhoto(row.photo_url, id)) throw new HttpError(404, 'No picture.');
  // which original this preview belongs to (a re-uploaded picture gets a new preview)
  const src = `${row.photo_url === 'db' ? `db:${row.plen}` : String(row.photo_url)}|${row.created_at}`;

  let out = row.src === src && row.data ? Buffer.from(row.data) : null;
  if (!out) {
    let original;
    if (row.photo_url === 'db') {
      const p = await db().execute({ sql: 'SELECT data FROM rsvp_photos WHERE rsvp_id = ?', args: [id] });
      if (!p.rows.length) throw new HttpError(404, 'No picture.');
      original = Buffer.from(p.rows[0].data);
    } else {
      // safePhoto() above only lets Vercel Blob https URLs through
      let f;
      try { f = await fetch(String(row.photo_url)); } catch { throw new HttpError(502, 'Could not reach the picture.'); }
      if (!f.ok) throw new HttpError(404, 'Picture not available.');
      if (Number(f.headers.get('content-length')) > 15_000_000) throw new HttpError(413, 'Picture too large to preview.');
      original = Buffer.from(await f.arrayBuffer());
      if (original.length > 15_000_000) throw new HttpError(413, 'Picture too large to preview.');
    }
    const { default: sharp } = await import('sharp');
    try {
      out = await sharp(original, { failOn: 'none', limitInputPixels: 50_000_000 /* phone photos are 12–50 MP; stops huge decompression bombs */ })
        .rotate() // respect phone orientation
        .resize(SIZE, SIZE, { fit: 'cover', position: 'attention' })
        .webp({ quality: 62, effort: 4 })
        .toBuffer();
    } catch {
      throw new HttpError(415, 'This picture type cannot be previewed.');
    }
    await db().execute({
      sql: 'INSERT INTO rsvp_thumbs (rsvp_id, src, data) VALUES (?, ?, ?) ON CONFLICT(rsvp_id) DO UPDATE SET src = excluded.src, data = excluded.data',
      args: [id, src, out],
    });
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'image/webp');
  res.setHeader('Content-Length', out.length);
  // the URL carries a version (?v=), so the phone may keep it a week; private = never on a shared cache
  res.setHeader('Cache-Control', 'private, max-age=604800');
  res.end(out);
});
