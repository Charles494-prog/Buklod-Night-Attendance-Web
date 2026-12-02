import { handle, requireMethod, readJson, env, safeEqual, makeToken, sessionCookie, SESSION_SECONDS, send, HttpError, clientIp, pinAttempt, pinOk } from './_lib.js';

// Wrong-PIN throttle kept in the shared database and counted BEFORE the PIN is compared, so guesses
// sent in parallel or spread over several server instances are all counted.
// Per phone/network: 10 tries per 10 minutes. No all-networks cap: a stranger spamming wrong PINs
// must never be able to lock the real staff out on event night.
const MAX_FAILS = 10;
const LOCKED = 'Too many wrong PINs. Please wait 10 minutes and try again.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default handle(async (req, res) => {
  requireMethod(req, 'POST');
  const pinEnv = env('STAFF_PIN');
  env('SESSION_SECRET');

  const body = await readJson(req);
  const pin = body?.pin;
  if (typeof pin !== 'string' || pin.length === 0 || pin.length > 100) {
    throw new HttpError(400, 'Enter the staff PIN.');
  }

  const ipKey = 'login:' + clientIp(req);
  await pinAttempt(res, [[ipKey, MAX_FAILS, LOCKED]]);
  if (!safeEqual(pin, pinEnv)) {
    await sleep(1000);
    throw new HttpError(401, 'That PIN is not right. Please try again.');
  }
  await pinOk(ipKey);
  res.setHeader('Set-Cookie', sessionCookie(makeToken(), SESSION_SECONDS));
  send(res, 200, { ok: true });
});
