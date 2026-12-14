# Dear Stranger

Anonymous letters between strangers. No accounts, no feeds, no likes, no trackers.

This is a working build, not a mock-up: you can write, read, respond, echo, save, back up and restore, report, moderate and delete. **Letters marked EXAMPLE are fictional samples.**

## Run it (zero dependencies, zero cost)

Needs Node 22.13+ only. There is nothing to `npm install`.

```bash
npm start            # http://127.0.0.1:3000  (seeds labelled example letters on first run)
npm test             # 80 tests: crypto, API, privacy and security boundaries, UI source rules
```

Admin console (off until you configure it):

```bash
npm run admin-init   # prints an admin secret, ADMIN_SECRET_SHA256 and ADMIN_TOTP_SECRET once; stores nothing
ADMIN_SECRET_SHA256=... [ADMIN_TOTP_SECRET=...] npm start     # then open /admin
```

Other commands: `npm run backup` (SQLite `VACUUM INTO`, keeps 14), `npm run purge -- --examples`.

| Env var | Purpose |
|---|---|
| `SERVER_SECRET` | 64+ hex chars. Required when `NODE_ENV=production` (dev generates one in `data/`). |
| `ADMIN_SECRET_SHA256`, `ADMIN_TOTP_SECRET` | Enable the admin console (TOTP optional but recommended). |
| `PORT`, `HOST`, `DATA_DIR` | Network and storage location. |
| `TRUST_PROXY=1` | Read the client IP from `cf-connecting-ip` / `x-forwarded-for` (only behind a proxy you control). |
| `SEED_EXAMPLES=1/0` | Force example letters on/off (default: on in dev, off in production). |

## What is real, and what is not

**Working and tested:** landing, write (3 steps, autosaved local drafts), discover (random, a "lighter" mood filter, letter of the day with an optional admin-curated pick, search, 9 categories, 3 shelves), reading, quick and free-text responses, echoes with a chain view, My desk (written / saved / responses / private notes / drafts), a private read count for writers, "keep it private" and "let it go" instead of publishing, delete your own letters and responses, time capsules with downloadable calendar reminders, report buttons, moderation queue, admin console, client-side-encrypted backup and restore, rate limits and proof-of-work, reading settings (theme, text size, calm motion) kept only in this browser, and a "Who runs this" page.

**Simulated or incomplete (be honest about these):**
- **Time capsules are access-control only.** The server holds the text and releases it on the date. It is not a cryptographic time-lock.
- **The read count is approximate.** It counts a reader who stayed long enough, once per page load; a reload can count twice, and your own visits from another device count.
- **No capsule notifications.** There is no email or contact channel by design, so capsules rely on a calendar file you download and on opening My desk.
- **Moderation is keyword and rule based.** It will miss hate speech and subtle abuse. Human review of reports is the real safety net.
- **No live deployment.** Nothing was published or created in any cloud account. A Cloudflare Workers + D1 adapter is *designed for* (the DB layer is D1-shaped and the handler is a Web `Request → Response` function) but **not written or tested**.
- **Animation uses a GSAP-shaped stand-in.** The sandbox this was built in could not download GSAP, so `public/js/motion.js` implements the same timeline, stagger and scroll-reveal calls on the Web Animations API. If you drop `gsap.min.js` (and `ScrollTrigger.min.js`) into `public/vendor/`, the app loads them instead. That path is written but has not been tested.
- **Icons are hand-drawn paths** because no icon library could be installed. There are no photographs, by design.
- **The "Who runs this" page is placeholder policy.** The owner must confirm its funding line, the 18+ line and the contact line before launch.
- Telugu/Hindi text renders with system fonts (bundled fonts are Latin subsets).
- No real-time "crisis detection". Letters about pain get a support note; nobody monitors them.

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/PRIVACY-MODEL.md](docs/PRIVACY-MODEL.md).
