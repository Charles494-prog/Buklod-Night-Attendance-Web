# Buklod Night – Attendance

A small staff site for **Buklod Night**, the CFO (Christian Family Organizations) formal night for married couples. Staff at the venue door sign in with a shared PIN, search a couple's name and tap **Present**. A **Photos** tab shows every couple's uploaded wedding photo with per-photo and "Download all" buttons, so staff can build the slideshow.

It reads and writes the **same Turso (libSQL) database** as the public Buklod Night RSVP site: the RSVP site creates rows in `rsvps`; this site only searches them and sets `present_at`. Both sites run the same idempotent `CREATE TABLE IF NOT EXISTS` schema plus a guarded `ALTER TABLE rsvps ADD COLUMN consent_at TEXT` ("duplicate column" errors ignored) on first request, so the table ends up identical whichever site runs first.

The page lists guests' names and wedding photos (personal data), so it is `noindex` and every API call requires a signed staff session.

## Stack
- Static `index.html`, `app.js`, `style.css` (no framework)
- Vercel Node serverless functions in `api/` (ES modules), only dependency `@libsql/client`
- Node 20+

| Endpoint | Auth | Purpose |
|---|---|---|
| `POST /api/login` `{pin}` | – | Sets a 12-hour HttpOnly, Secure, SameSite=Strict session cookie (HMAC-SHA256 signed) |
| `POST /api/logout` | – | Clears the cookie |
| `GET /api/guests?q=` | yes | Up to 50 matches (or the 50 most recent) with `photo_url`, plus totals `{registered, present}` |
| `GET /api/photos` | yes | Every couple with a photo, newest first: `id, husband, wife, photo_url, created_at` |
| `POST /api/present` `{id, present}` | yes | Marks a couple present (`true`) or undoes it (`false`) |

## Environment variables
| Name | Description |
|---|---|
| `TURSO_DATABASE_URL` | Same database URL as the RSVP site (`libsql://…`) |
| `TURSO_AUTH_TOKEN` | Turso token with write access |
| `STAFF_PIN` | Shared PIN for door staff. Set it only in Vercel; it is never stored in this repo |
| `SESSION_SECRET` | Long random string, e.g. `openssl rand -hex 32` (changing it signs everyone out) |
| `RSVP_QR_SECRET` | Same value as in the invitation project. Verifies the signed QR on each ticket (`BN1.<id>.<sig>`). If unset, signatures are not checked (a warning is logged). |

See `.env.example`. If any is missing, the API answers with a clear 500 JSON error.

## Deploy on Vercel
1. In Vercel, **Add New → Project** and import this GitHub repo (no build settings needed).
2. Under **Settings → Environment Variables**, add the four variables above (use the same Turso URL/token as the RSVP site).
3. Deploy. Done.

## Local check
```sh
npm install
npm run check   # node --check on every file
npm run smoke   # runs the API against a throwaway local file:test.db
```
`scripts/` is excluded from deployment via `.vercelignore`.

## Security notes
- PIN compared in constant time (`crypto.timingSafeEqual` on SHA-256 hashes).
- Every failed login waits 1 second, and after 10 failures an IP is locked out for 10 minutes (HTTP 429). This state lives in function memory, so on serverless it is **best-effort only**: each instance has its own counter, cold starts reset it, and an attacker rotating IPs avoids it. A short numeric PIN is guessable with enough effort, so use at least 6 digits, share it only with door staff, and change `STAFF_PIN` (or `SESSION_SECRET`, to sign everyone out) after the event.
- Photo URLs are only passed through if they are `https://*.public.blob.vercel-storage.com/` (Vercel Blob), matching the CSP `img-src`/`connect-src`. Downloads fetch the image and save it as `Husband-Wife.<ext>` with a sanitized name; this needs the Blob store to allow cross-origin GET (public Vercel Blob URLs do).
- Queries are parameterized; `%` and `_` in searches are escaped.
- Security headers (CSP without inline scripts, `frame-ancestors 'none'`, nosniff, Referrer-Policy, HSTS) are set in `vercel.json`.

## Removing a record

Each couple has a remove button (bin icon) with a confirmation. It permanently deletes their RSVP from Turso. To also delete their wedding picture automatically, connect the RSVP project's **Blob** store to this project too (Vercel → this project → Storage → connect `wedding-photos`), which adds `BLOB_READ_WRITE_TOKEN`. Without it, the record is removed and staff are told to delete the picture in Vercel → Storage → Blob. Every removal is logged (Vercel → Logs).
