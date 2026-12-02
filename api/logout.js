import { handle, requireMethod, sessionCookie, send } from './_lib.js';

export default handle(async (req, res) => {
  requireMethod(req, 'POST');
  res.setHeader('Set-Cookie', sessionCookie('', 0));
  // drop cached guest pictures/previews from this phone (they are cached for speed while signed in)
  res.setHeader('Clear-Site-Data', '"cache"');
  send(res, 200, { ok: true });
});
