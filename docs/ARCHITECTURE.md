# Architecture

**Stack:** Node 22 (ESM), `node:sqlite` (SQLite with FTS5, WAL, `secure_delete`), Web Crypto. No npm packages, no build step, no third-party scripts. Frontend is vanilla ES modules.

**Why:** the project must cost nothing, be maintainable by one person, and be auditable. Zero dependencies removes supply-chain risk and means "what runs" equals "what's in the repo". The sandbox this was built in could not install packages anyway.

```
server/app.js      Web-standard handler (Request, {ip}) => Response; all API routes
server/admin.js    Admin API: counts + held/reported public text only (source-audited by tests)
server/moderation.js  rule-based checks: reject / hold / care-flag
server/db-node.js  D1-shaped async DB API over node:sqlite (first/all/run/exec/batch/scrub)
server/index.js    HTTP server, static files, CSP and security headers, build manifest
public/js/crypto.js   client crypto (shared with tests)    public/js/library.js  encrypted library + sync
public/js/pages/*     one module per page, DOM-built (never innerHTML)
public/js/motion.js   motion layer (GSAP-shaped, Web Animations based; real GSAP optional in public/vendor/)
public/js/prefs.js    reading settings, stored only in this browser (localStorage key ds-reading)
```

**Frontend rules (enforced by a test):** no `innerHTML`/`eval`; strict CSP `script-src 'self'; style-src 'self'` so there are no inline scripts or style attributes; no external hosts; fonts self-hosted (OFL).

**Abuse control without a third-party captcha:** HMAC-signed one-time proof-of-work challenges (default 14 bits), per-bucket rate limits (daily-rotating HMAC of IP, ≤1 day retention), duplicate-content hashing, origin checks, automatic hold on reports.

**Cost triggers.** One small VM or free tier is enough at low volume. Watch: SQLite file size and the 14 daily backups; outbound bandwidth; if moved to Cloudflare D1 free tier: 100k rows written/day and 5M rows read/day, and Workers 100k requests/day and 10 ms CPU per request. Proof-of-work difficulty is the knob for CPU abuse. Nothing here requires a paid service.

**Curated letter of the day.** An admin can pin eligible letters (never ones flagged for care, never opted-out ones). The `curated` table holds only a letter id and a day. The daily pick prefers curated letters and falls back to any eligible letter. Picks and unpicks are written to the admin audit log.

**Mood filter.** `mood=light` limits list, search and random results to gratitude, hope and love. Unknown values are ignored.

**Names kept from the old project name.** The hash domain strings (`elsewhere/author/v1:` and similar), the `x-elsewhere-admin` header and the IndexedDB name `elsewhere` were not renamed. Changing them would orphan existing tokens and local libraries.
