import crypto from 'node:crypto';
import { createClient } from '@libsql/client';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS rsvps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  husband TEXT NOT NULL,
  wife TEXT NOT NULL,
  search TEXT NOT NULL,
  photo_url TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  present_at TEXT
)`,
  `CREATE INDEX IF NOT EXISTS rsvps_search ON rsvps(search)`,
  'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS rsvp_photos (rsvp_id INTEGER PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL)',
  // small preview of each wedding picture (the original stays full quality); src = which original it was made from
  'CREATE TABLE IF NOT EXISTS rsvp_thumbs (rsvp_id INTEGER PRIMARY KEY, src TEXT NOT NULL, data BLOB NOT NULL)',
  // wrong-PIN counters shared by every server instance (in-memory counters reset per instance)
  'CREATE TABLE IF NOT EXISTS pin_fails (key TEXT PRIMARY KEY, n INTEGER NOT NULL, first INTEGER NOT NULL)',
];

export const COOKIE = 'bn_staff';
const SESSION_MS = 12 * 60 * 60 * 1000;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function env(name) {
  const v = process.env[name];
  if (!v) {
    // the variable name goes to the server log only, never to the (unauthenticated) client
    console.error(JSON.stringify({ level: 'error', msg: 'missing environment variable', name }));
    throw new HttpError(500, 'The server is not set up yet. Please tell the organizer.');
  }
  return v;
}

let client;
let schemaReady;

export function db() {
  if (!client) {
    const url = env('TURSO_DATABASE_URL');
    const opts = { url };
    if (!url.startsWith('file:')) opts.authToken = env('TURSO_AUTH_TOKEN');
    client = createClient(opts);
  }
  return client;
}

export async function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      // one round trip for the tables/indexes plus the column list, then ALTER only what is missing
      const out = await db().batch([...SCHEMA, 'PRAGMA table_info(rsvps)'], 'write');
      const have = new Set(out.at(-1).rows.map((c) => String(c.name)));
      const add = [];
      for (const col of ['consent_at', 'photo_received_at']) if (!have.has(col)) add.push(`ALTER TABLE rsvps ADD COLUMN ${col} TEXT`);
      // attending alone (same as the invitation's lib/db.js): wife is empty
      if (!have.has('solo')) add.push('ALTER TABLE rsvps ADD COLUMN solo INTEGER NOT NULL DEFAULT 0');
      for (const sql of add) {
        try {
          await db().execute(sql);
        } catch (e) {
          // another instance may have added it at the same moment
          if (!/duplicate column/i.test(String(e?.message))) throw e;
        }
      }
    })().catch((e) => {
      schemaReady = undefined;
      throw e;
    });
  }
  return schemaReady;
}

export function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

export async function readJson(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
    try {
      return JSON.parse(String(req.body));
    } catch {
      throw new HttpError(400, 'Invalid JSON body.');
    }
  }
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw new HttpError(413, 'Body too large.');
  }
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Invalid JSON body.');
  }
}

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();

export function safeEqual(a, b) {
  return crypto.timingSafeEqual(sha(a), sha(b));
}

// The key includes the staff PIN: changing STAFF_PIN (lost phone, staff left) signs every phone out.
function sign(payload) {
  const key = `${env('SESSION_SECRET')}|${sha(env('STAFF_PIN')).toString('hex')}`;
  return crypto.createHmac('sha256', key).update(payload).digest('base64url');
}

export function makeToken() {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + SESSION_MS })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

export function verifyToken(token) {
  if (typeof token !== 'string') return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  if (!safeEqual(sig, sign(payload))) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return typeof exp === 'number' && exp > Date.now();
  } catch {
    return false;
  }
}

export function getCookie(req, name) {
  const header = req.headers?.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export function sessionCookie(token, maxAgeSec) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSec}`;
}

export const SESSION_SECONDS = SESSION_MS / 1000;

export function requireAuth(req) {
  env('SESSION_SECRET');
  env('STAFF_PIN');
  if (!verifyToken(getCookie(req, COOKIE))) throw new HttpError(401, 'Please sign in.');
}

export function requireMethod(req, method) {
  if (req.method !== method) throw new HttpError(405, 'Method not allowed.');
}

/** Client IP: Vercel sets x-real-ip / x-vercel-forwarded-for itself; x-forwarded-for is a fallback for local runs. */
export function clientIp(req) {
  const h = req.headers || {};
  return String(h['x-real-ip'] || h['x-vercel-forwarded-for'] || h['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
}

/**
 * Count a PIN attempt BEFORE the PIN is compared (so guesses sent all at once are counted too),
 * in the shared database (so every server instance sees the same count). Throws 429 once a key
 * has used up `max` attempts in the window. Call pinOk(keys) after a right PIN.
 */
export async function pinAttempt(res, keys, windowMs = 10 * 60 * 1000) {
  await ensureSchema();
  const now = Date.now(), old = now - windowMs;
  const out = await db().batch([{ sql: 'DELETE FROM pin_fails WHERE first < ? AND n > 0', args: [old - windowMs] }, ...keys.map(([key]) => ({
    sql: `INSERT INTO pin_fails (key, n, first) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET
            n = CASE WHEN first < ? THEN 1 ELSE n + 1 END, first = CASE WHEN first < ? THEN excluded.first ELSE first END
          RETURNING n, first`,
    args: [key, now, old, old],
  }))], 'write');
  keys.forEach(([, max, message], i) => {
    const { n, first } = out[i + 1].rows[0];
    if (Number(n) > max) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((Number(first) + windowMs - now) / 1000))));
      throw new HttpError(429, message);
    }
  });
}
export async function pinOk(perIpKey, sharedKeys = []) {
  await db().batch([
    { sql: 'DELETE FROM pin_fails WHERE key = ?', args: [perIpKey] },
    ...sharedKeys.map((k) => ({ sql: 'UPDATE pin_fails SET n = MAX(n - 1, 0) WHERE key = ?', args: [k] })),
  ], 'write');
}

/** Wrap a handler: JSON errors only, never stack traces. */
export function handle(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      console.error(JSON.stringify({ level: 'error', msg: e?.message || String(e) }));
      send(res, 500, { error: 'Something went wrong. Please try again.' });
    }
  };
}

const PHOTO_RE = /^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\//i;
/** Only pass through Vercel Blob https URLs (matches the CSP); anything else is treated as no photo. */
export function safePhoto(url, id, created) {
  // picture stored in rsvp_photos. ?v= = when the RSVP was made: RSVP numbers can be reused after a
  // removal, so without it a phone would keep showing the OLD couple's cached picture for the new one.
  if (url === 'db') return `/api/photo?id=${Number(id)}${created ? '&v=' + ver(created) : ''}`;
  return typeof url === 'string' && PHOTO_RE.test(url) ? url : null;
}

/** Columns every guest-returning endpoint selects, and how a row becomes JSON. */
export const GUEST_COLS = 'id, husband, wife, solo, present_at, photo_url, photo_received_at, created_at';
const ver = (s) => crypto.createHash('sha1').update(String(s)).digest('base64url').slice(0, 8);
/** Lightweight preview URL; v changes when the original picture changes, so phones can cache it. */
export function thumbUrl(photoUrl, id, created) {
  if (!photoUrl) return null;
  const v = ver(`${photoUrl}|${created ?? ''}`);
  return `/api/thumb?id=${Number(id)}&v=${v}`;
}

export function guestJson(g) {
  const photo = safePhoto(g.photo_url, g.id, g.created_at);
  return {
    id: Number(g.id), husband: g.husband, wife: g.wife ?? '',
    solo: Number(g.solo) === 1 || !String(g.wife ?? '').trim(), present_at: g.present_at ?? null,
    photo_url: photo, thumb_url: photo && thumbUrl(g.photo_url, g.id, g.created_at), has_photo: Boolean(photo),
    // received = staff marked it, or the couple uploaded one through the RSVP page
    photo_received: Boolean(g.photo_received_at || photo),
    photo_received_at: g.photo_received_at ?? null,
  };
}

export async function getSetting(key, fallback) {
  const r = await db().execute({ sql: 'SELECT value FROM settings WHERE key = ?', args: [key] });
  return r.rows.length ? JSON.parse(String(r.rows[0].value)) : fallback;
}

/**
 * Counts for the header plus a cheap "stamp" that changes whenever any guest is added,
 * removed, checked in/out or gets a picture mark. Staff phones poll the stamp
 * (/api/pulse) and only reload the list when it moved, so updates feel live without
 * pushing whole lists around. One aggregate over a small table.
 */
export const TOTALS_SQL = `SELECT COUNT(*) AS registered, COUNT(present_at) AS present,
  SUM(CASE WHEN photo_received_at IS NOT NULL OR (photo_url IS NOT NULL AND photo_url <> '') THEN 1 ELSE 0 END) AS pictures,
  COALESCE(MAX(id), 0) AS maxid, COALESCE(SUM(id), 0) AS idsum,
  COALESCE(SUM(CASE WHEN present_at IS NOT NULL THEN id * 7 + length(present_at) END), 0) AS psum,
  COALESCE(SUM(CASE WHEN photo_received_at IS NOT NULL OR (photo_url IS NOT NULL AND photo_url <> '') THEN id END), 0) AS picsum
  FROM rsvps`;

export function totalsFrom(row) {
  const t = { registered: Number(row.registered), present: Number(row.present), pictures: Number(row.pictures || 0) };
  const stamp = [row.registered, row.present, row.pictures || 0, row.maxid, row.idsum, row.psum, row.picsum].join('.');
  return { totals: t, stamp };
}

export async function totals() {
  return totalsFrom((await db().execute(TOTALS_SQL)).rows[0]).totals;
}

/** Run a statement and the totals query in ONE round trip to the database. */
export async function withTotals(stmt, mode = 'read') {
  const [r, t] = await db().batch([stmt, TOTALS_SQL], mode);
  return { rows: r.rows, ...totalsFrom(t.rows[0]) };
}

/**
 * Read what a scanner or staff member gave us. Returns { id, check(row) }: look the row up by id,
 * then call check(row) (needs row.created_at), which throws if the ticket does not belong to it.
 *  - "BN2.<id>.<sig>": sig = first 12 base64url chars of HMAC-SHA256("<id>|<created_at>", RSVP_QR_SECRET).
 *    Tied to when the RSVP was made, so if a record is removed and its number is used again,
 *    the old ticket is refused.
 *  - "BN1.<id>.<sig>" (old format, HMAC of the id only): accepted only for RSVPs made before
 *    BN1_UNTIL (when the invitation site switched to BN2), so guests registered before then keep
 *    working tickets, but an old ticket can never match a newer couple who got the same number.
 *  - plain RSVP number ("42", "#0042"): staff typing what is printed on the ticket.
 */
export const BN1_UNTIL = '2026-12-02 06:25:00'; // UTC; invitation site went live with BN2 at 06:24
const BAD_TICKET = 'This QR code is not a valid Buklod Night ticket. It may be for a removed RSVP.';

export function parseTicket(code) {
  if (typeof code !== 'string' || code.length > 200) throw new HttpError(400, 'Unreadable code.');
  const s = code.trim();
  const tok = /^BN([12])\.(\d{1,9})\.([A-Za-z0-9_-]{12})$/.exec(s);
  if (tok) {
    const [, ver, idStr, sig] = tok;
    // fail closed: without the secret a QR cannot be checked, so it is not accepted at all
    const secret = env('RSVP_QR_SECRET');
    const mac = (msg) => crypto.createHmac('sha256', secret).update(msg).digest('base64url').slice(0, 12);
    if (ver === '1' && !safeEqual(mac(idStr), sig)) throw new HttpError(400, BAD_TICKET);
    return {
      id: Number(idStr),
      check(row) {
        const created = String(row.created_at ?? '');
        const good = ver === '2' ? safeEqual(mac(`${idStr}|${created}`), sig) : created < BN1_UNTIL;
        if (!good) throw new HttpError(400, BAD_TICKET);
      },
    };
  }
  const num = /^#?0*(\d{1,9})$/.exec(s);
  if (num && Number(num[1]) > 0) return { id: Number(num[1]), check() {} };
  throw new HttpError(400, 'This is not a Buklod Night ticket.');
}
