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
  if (!v) throw new HttpError(500, `Server is not configured: missing ${name}.`);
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

function sign(payload) {
  return crypto.createHmac('sha256', env('SESSION_SECRET')).update(payload).digest('base64url');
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
  if (!verifyToken(getCookie(req, COOKIE))) throw new HttpError(401, 'Please sign in.');
}

export function requireMethod(req, method) {
  if (req.method !== method) throw new HttpError(405, 'Method not allowed.');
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
 * Read what a scanner or staff member gave us: a signed QR token "BN1.<id>.<sig>"
 * (sig = first 12 base64url chars of HMAC-SHA256(String(id), RSVP_QR_SECRET)),
 * or a plain RSVP number ("42", "#0042"). Returns the id, or throws.
 * Plain numbers are allowed: they are printed on the ticket and staff can type them anyway.
 */
export function parseTicket(code) {
  if (typeof code !== 'string' || code.length > 200) throw new HttpError(400, 'Unreadable code.');
  const s = code.trim();
  const tok = /^BN1\.(\d{1,9})\.([A-Za-z0-9_-]{12})$/.exec(s);
  if (tok) {
    const secret = process.env.RSVP_QR_SECRET;
    if (!secret) {
      console.warn(JSON.stringify({ level: 'warn', msg: 'RSVP_QR_SECRET is not set; QR signatures are not checked' }));
    } else {
      const want = crypto.createHmac('sha256', secret).update(tok[1]).digest('base64url').slice(0, 12);
      if (!safeEqual(want, tok[2])) throw new HttpError(400, 'This QR code is not a valid Buklod Night ticket.');
    }
    return Number(tok[1]);
  }
  const num = /^#?0*(\d{1,9})$/.exec(s);
  if (num && Number(num[1]) > 0) return Number(num[1]);
  throw new HttpError(400, 'This is not a Buklod Night ticket.');
}
