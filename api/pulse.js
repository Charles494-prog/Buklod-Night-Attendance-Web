import { handle, requireMethod, requireAuth, ensureSchema, db, send, HttpError, TOTALS_SQL, totalsFrom } from './_lib.js';

// Tiny "has anything changed?" check that staff phones call every few seconds.
// GET /api/pulse?since=<stamp>  ->  { same: true }  or  { stamp, totals }
export default handle(async (req, res) => {
  requireMethod(req, 'GET');
  requireAuth(req);
  let since = req.query?.since;
  if (since === undefined) since = new URL(req.url || '/', 'http://x').searchParams.get('since') ?? '';
  if (typeof since !== 'string' || since.length > 200) throw new HttpError(400, 'Invalid stamp.');
  await ensureSchema();
  const { stamp, totals } = totalsFrom((await db().execute(TOTALS_SQL)).rows[0]);
  send(res, 200, since === stamp ? { same: true } : { stamp, totals });
});
