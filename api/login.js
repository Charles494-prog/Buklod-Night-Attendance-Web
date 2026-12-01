import { handle, requireMethod, readJson, env, safeEqual, makeToken, sessionCookie, SESSION_SECONDS, send, HttpError } from './_lib.js';

// Best-effort per-IP throttle. Lives in this function instance's memory only:
// serverless instances are short-lived and not shared, so it is not a guarantee.
const MAX_FAILS = 10;
const LOCK_MS = 10 * 60 * 1000;
const failures = new Map(); // ip -> { n, first, lockedUntil }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function clientIp(req) {
  return String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
}

export default handle(async (req, res) => {
  requireMethod(req, 'POST');
  const pinEnv = env('STAFF_PIN');
  env('SESSION_SECRET');

  const ip = clientIp(req);
  const now = Date.now();
  let rec = failures.get(ip);
  if (rec && !rec.lockedUntil && now - rec.first > LOCK_MS) { failures.delete(ip); rec = undefined; }
  if (rec?.lockedUntil) {
    if (rec.lockedUntil > now) {
      res.setHeader('Retry-After', String(Math.ceil((rec.lockedUntil - now) / 1000)));
      throw new HttpError(429, 'Too many wrong PINs. Please wait 10 minutes and try again.');
    }
    failures.delete(ip);
  }
  if (failures.size > 5000) failures.clear();

  const body = await readJson(req);
  const pin = body?.pin;
  if (typeof pin !== 'string' || pin.length === 0 || pin.length > 100) {
    throw new HttpError(400, 'Enter the staff PIN.');
  }

  if (!safeEqual(pin, pinEnv)) {
    const r = failures.get(ip) || { n: 0, first: now };
    r.n += 1;
    if (r.n >= MAX_FAILS) r.lockedUntil = now + LOCK_MS;
    failures.set(ip, r);
    await sleep(1000);
    throw new HttpError(401, 'That PIN is not right. Please try again.');
  }
  failures.delete(ip);
  res.setHeader('Set-Cookie', sessionCookie(makeToken(), SESSION_SECONDS));
  send(res, 200, { ok: true });
});
