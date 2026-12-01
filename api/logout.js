import { handle, requireMethod, sessionCookie, send } from './_lib.js';

export default handle(async (req, res) => {
  requireMethod(req, 'POST');
  res.setHeader('Set-Cookie', sessionCookie('', 0));
  send(res, 200, { ok: true });
});
