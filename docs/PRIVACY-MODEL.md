# Privacy model

**Encryption is not anonymity.** Public letters and responses must be readable by strangers, so they are stored as plain text. Encryption matters for the *private* parts: drafts, saved letters, written/responded lists and deletion keys.

## What is encrypted, and how
- The browser makes a 32-byte secret **S**. HKDF-SHA256 derives (a) an `authToken` (sent as a bearer; the server stores only its SHA-256) and (b) a non-extractable AES-256-GCM key. The key never leaves the browser.
- Backup blob: `v1.<iv‖ciphertext>`; plaintext padded to 1 KiB steps; the version is bound as AAD, so a blob relabelled with another version fails to decrypt.
- Recovery key = S + 3 checksum bytes as 56 Crockford base32 characters. Nobody can reset it.
- Backup is **off by default** and only turns on after the user confirms they saved the key.
- Each letter/response has its own random `authorToken`; the server keeps only `SHA-256("elsewhere/author/v1:"+token)`. Tokens are unlinkable across letters and unrelated to S.

## What the server and admin can see
| | Server stores | Admin can see |
|---|---|---|
| Public letters/responses | plain text | yes (only if held or reported; counts otherwise) |
| Author identity | hash of a per-letter random token | no |
| IP | never stored; daily HMAC bucket ≤1 day | no |
| Library / drafts / saved | ciphertext, only if backup on | row count only |
| Reports | reason, target, note, day | yes, no reporter identity |
| Time capsule | plain text, hidden until date | only if reported |

**Read count.** `POST /api/letters/:id/read` adds 1 to a single per-letter counter (`letter_reads`: `letter_id`, `n`). There is no row per read, no timestamp, and no reader information. The abuse limiter for this route uses one shared action name, so rate-limit rows never contain a letter id and cannot show what a given address read. The reply is identical whether or not anything was counted. Only the author can read the number, via `GET /api/letters/:id/status` with that letter's own token (one request per letter, never a bulk call, so letters are not linked together). The same status reply now also carries two counts, published responses and published echoes, so the Postbox on My desk can tell you what is new. The device keeps the counts it saw last time and subtracts. The server learns nothing new: it was already answering that one letter for that letter's token, and it never says who responded. Tests: `tests/engagement.test.js`, `tests/postbox.test.js`. Known limits: approximate, can be inflated by the writer's own visits or by someone reloading (capped at 240 pings per hour per address bucket).

**Private notes.** "Keep it private" saves to the local library only. It never calls the server (tested in the browser by scanning requests and the database file). With backup on, notes travel inside the same encrypted blob as the rest of the library. The local library is stored unencrypted in this browser's IndexedDB, as before.

**Capsule reminders.** Built in the browser as an `.ics` file containing the date and the site address only (no title, text or letter id).

The "Saved" tab sends saved letter IDs to `/api/lookup` to render them. The server sees them during that request and neither stores nor logs them.

**Reading settings.** Theme, text size and calm motion are stored in this browser under one localStorage key (`ds-reading`). They are never sent to the server. A test checks that only those three keys are written.

**Curated pick.** The admin picker lists titles of public, eligible letters only. It cannot see private libraries, author tokens or IP buckets.

## How it is demonstrated
80 automated tests, plus a browser E2E run: disk byte-scans for canary strings (draft text, raw tokens, recovery key, IPs) after publishing and backing up; route inventory; source audit of the admin module (no `SELECT *`, no author/auth hashes, `library` only in `COUNT(*)`); library access matrix; admin session/CSRF/brute-force/TOTP; deletion leaves no text in the DB or its WAL (a bug the E2E run found and fixed: `scrub()` now truncates the WAL after deletes and removals).

## Limits (also shown to users at /privacy)
- Web-delivered E2EE cannot defend against a server that ships malicious JavaScript. Mitigations: strict CSP and a `/build.json` SHA-256 manifest of every served file. This is detectable, not prevented.
- Time capsules are not encrypted.
- Rollback to an older backup blob is detectable only if the client remembers the last version it saw.
- Network/ISP/host metadata, timing correlation and writing style can deanonymise people.
- Operator backups can hold deleted text up to 14 days.
- Keyword moderation is weak for hate speech.
- Locally, the library sits unencrypted in the browser's IndexedDB: anyone with access to the unlocked device profile can read it.

## Return features added in round two (what they store, and where)

| Feature | Where it lives | What the server sees |
|---|---|---|
| Postbox (new responses, echoes, opened capsules) | Counts compared on the device against what it saw last | Nothing new. One status request per letter, with that letter's own token. |
| Reading reminder | A calendar file built on the device, weekly or monthly, ends after 26 weeks or 12 months | Nothing. No email, no push, no service worker. |
| Writing prompts and archive | A static list in the page. Today's prompt is picked from the date | Nothing. Which prompt you looked at or used is not recorded. |
| Letter to my future self | A private note on the device with an open date, in the encrypted library if backup is on | Nothing, apart from the same opaque backup blob as any note. |
| Feeling buttons (hopeful, love, never sent) | A category filter on the existing random route | The category name, in the URL, like any category browse. |
| Admin "Is it working?" | Totals over letters: share of week-old letters that were answered or echoed, echo share, sealed capsule count | The admin sees totals only. The module still cannot read the private read counter (a test enforces it) and nothing is tied to a visitor. |

**The future-self lock is not cryptographic.** The app does not show the text until the date, but the note sits on the device like any private note. Someone with the browser, or a person who edits the page, can read it earlier. The interface says so in the dialog and on the desk. Real time-lock encryption needs a third party that holds a key until a date, which would reintroduce an operator. It is on the roadmap as "not planned".

**What is deliberately not measured.** Day-1, day-7 and day-30 return rates, returning-visitor share and letters per visit all need a stable visitor identifier. This site has none and will not get one. The Postbox and reminders bring people back without it.
