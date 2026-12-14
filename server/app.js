// Dear Stranger application core: a Web-standard handler: (Request, {ip}) => Response.
// No Node-only APIs here, so it can run on Node (server/index.js) or Cloudflare Workers.
//
// PRIVACY INVARIANTS enforced in this file (and checked by tests/privacy.test.js):
//  1. No route ever returns author_hash, content_hash, or any library row to anyone but
//     the holder of the matching bearer token (library), letters never expose author data.
//  2. IP addresses are never stored or logged. They are only used, in memory, to derive an
//     HMAC bucket under a key that rotates daily.
//  3. Library blobs are opaque ciphertext. This file never parses, decrypts or logs them.
//  4. Every anonymous credential is stored only as a salted-by-purpose SHA-256 hash.

import {
  b64u, sha256Hex, hmacHex, safeEqual, randomId, ID_RE, refOf, dayOf, isRealDay, addYears,
  cleanText, wordCount, excerpt, json, HttpError, TOKEN_RE, fromHex,
} from './util.js';
import { SCHEMA, SCHEMA_VERSION, DEFAULT_SETTINGS, DEFAULT_CATEGORIES, DEFAULT_COLLECTIONS, QUICK_RESPONSES, LIGHT_CATEGORIES, REPORT_REASONS, SEVERE_REASONS, CRISIS_RESOURCES } from './schema.js';
import { assess, HOLD_MESSAGE } from './moderation.js';
import { registerAdmin } from './admin.js';

const enc = new TextEncoder();

export const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), interest-cohort=(), browsing-topics=()',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'x-frame-options': 'DENY',
};

export async function migrate(db) {
  await db.exec(SCHEMA);
  const seeded = await db.first("SELECT v FROM meta WHERE k='schema_version'");
  if (!seeded) {
    await db.run("INSERT INTO meta(k,v) VALUES('schema_version',?)", String(SCHEMA_VERSION));
    await db.run("INSERT INTO meta(k,v) VALUES('order','0')");
    let i = 0;
    for (const [slug, label, blurb, color] of DEFAULT_CATEGORIES) {
      await db.run('INSERT INTO categories(slug,label,blurb,color,sort) VALUES(?,?,?,?,?)', slug, label, blurb, color, i++);
    }
    i = 0;
    for (const [slug, title, blurb, color, cats, kws] of DEFAULT_COLLECTIONS) {
      await db.run('INSERT INTO collections(slug,title,blurb,color,categories,keywords,sort) VALUES(?,?,?,?,?,?,?)',
        slug, title, blurb, color, JSON.stringify(cats), JSON.stringify(kws), i++);
    }
  }
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await db.run('INSERT OR IGNORE INTO settings(k,v) VALUES(?,?)', k, String(v));
  }
  try {
    // FTS5 "secure-delete": removed tokens are really erased from the index segments.
    await db.run("INSERT INTO letters_fts(letters_fts, rank) VALUES('secure-delete', 1)");
  } catch { /* older SQLite: search still works, deletion test will flag it */ }
}

function parseSecret(s) {
  if (typeof s !== 'string' || !/^[0-9a-f]{64,}$/i.test(s)) throw new Error('SERVER_SECRET must be at least 64 hex characters (32 bytes).');
  return fromHex(s);
}

function leadingZeroBits(bytes) {
  let n = 0;
  for (const b of bytes) {
    if (b === 0) { n += 8; continue; }
    n += Math.clz32(b) - 24;
    break;
  }
  return n;
}

export async function createApp({ db, env = {}, now = () => Date.now(), log = () => {} }) {
  await migrate(db);
  const secret = parseSecret(env.SERVER_SECRET);
  const routes = [];
  const state = { startedAt: now(), dayKeys: new Map(), settings: null, settingsAt: 0, lastRelease: 0 };

  const compile = (pattern) => new RegExp(`^${pattern.replace(/:[a-z]+/gi, '([^/]+)')}$`);
  const route = (method, pattern, access, handler) => routes.push({ method, pattern, access, regex: compile(pattern), names: [...pattern.matchAll(/:([a-z]+)/gi)].map((m) => m[1]), handler });

  // ---------- settings ----------
  async function settings(force = false) {
    if (!force && state.settings && now() - state.settingsAt < 5000) return state.settings;
    const rows = await db.all('SELECT k, v FROM settings');
    const out = { ...DEFAULT_SETTINGS };
    for (const { k, v } of rows) out[k] = typeof DEFAULT_SETTINGS[k] === 'number' ? Number(v) : v;
    state.settings = out;
    state.settingsAt = now();
    return out;
  }
  const bustSettings = () => { state.settings = null; };

  // ---------- anonymous abuse limiter (no IPs stored) ----------
  async function dayKey(day) {
    let k = state.dayKeys.get(day);
    if (!k) {
      k = enc.encode(await hmacHex(secret, `rl-key:${day}`));
      state.dayKeys.clear(); // old days' keys are forgotten
      state.dayKeys.set(day, k);
    }
    return k;
  }
  async function hit(c, action, windowSec) {
    const bucket = (await hmacHex(await dayKey(c.day), `${c.ip}|${action}`)).slice(0, 20);
    const win = Math.floor(c.now / 1000 / windowSec);
    const row = await db.first(
      'INSERT INTO ratelimit(bucket,win,n) VALUES(?,?,1) ON CONFLICT(bucket,win) DO UPDATE SET n=n+1 RETURNING n', bucket, win);
    if (Math.random() < 0.01) {
      await db.run('DELETE FROM ratelimit WHERE win < ?', Math.floor(c.now / 1000 / windowSec) - 2 * Math.max(1, Math.ceil(86400 / windowSec)));
      await db.run('DELETE FROM pow_used WHERE exp < ?', c.now);
    }
    return row.n;
  }
  async function limit(c, action, max, windowSec, message) {
    const n = await hit(c, action, windowSec);
    if (n > max) throw new HttpError(429, 'slow_down', message || 'You’re going a little fast. Take a breath and try again in a while.', { retryAfter: windowSec });
  }

  // ---------- proof-of-work (privacy-friendly bot friction; no third-party captcha) ----------
  async function issueChallenge(c) {
    const S = await settings();
    await limit(c, 'challenge', S.rl_challenge_hour, 3600);
    const bits = S.pow_bits;
    const exp = c.now + 10 * 60 * 1000;
    const payload = `${exp}.${randomId(12)}.${bits}`;
    const sig = (await hmacHex(secret, `pow:${payload}`)).slice(0, 32);
    return { challenge: `${payload}.${sig}`, bits, expires: exp };
  }
  async function verifyPow(c, pow) {
    const bad = (code, msg) => new HttpError(400, code, msg);
    if (!pow || typeof pow.challenge !== 'string' || typeof pow.nonce !== 'string' || pow.nonce.length > 40 || pow.challenge.length > 120) {
      throw bad('pow_required', 'Please try again. The page needs to check that you’re a person first.');
    }
    const parts = pow.challenge.split('.');
    if (parts.length !== 4) throw bad('pow_invalid', 'That check expired. Please try again.');
    const [exp, rnd, bits, sig] = parts;
    const expected = (await hmacHex(secret, `pow:${exp}.${rnd}.${bits}`)).slice(0, 32);
    if (!safeEqual(sig, expected) || Number(exp) < c.now) throw bad('pow_invalid', 'That check expired. Please try again.');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${pow.challenge}:${pow.nonce}`)));
    if (leadingZeroBits(digest) < Number(bits)) throw bad('pow_invalid', 'That check didn’t pass. Please try again.');
    const id = (await sha256Hex(pow.challenge)).slice(0, 32);
    try {
      await db.run('INSERT INTO pow_used(id, exp) VALUES(?,?)', id, Number(exp));
    } catch {
      throw bad('pow_replayed', 'That check was already used. Please try again.');
    }
  }

  // ---------- helpers ----------
  const authorHash = (token) => sha256Hex(`elsewhere/author/v1:${token}`);
  const libraryHash = (token) => sha256Hex(`elsewhere/library/v1:${token}`);
  const need = (cond, status, code, msg) => { if (!cond) throw new HttpError(status, code, msg); };

  async function readBody(c, max = 64 * 1024) {
    const ct = c.req.headers.get('content-type') || '';
    need(ct.includes('application/json'), 415, 'bad_content_type', 'Expected JSON.');
    const text = await c.req.text();
    need(text.length <= max, 413, 'too_large', 'That’s too large to send.');
    let data;
    try { data = JSON.parse(text); } catch { throw new HttpError(400, 'bad_json', 'That didn’t look right.'); }
    need(data && typeof data === 'object' && !Array.isArray(data), 400, 'bad_json', 'That didn’t look right.');
    return data;
  }
  const tokenHeader = (c) => {
    const t = c.req.headers.get('x-author-token');
    return t && TOKEN_RE.test(t) ? t : null;
  };
  async function nextOrder() {
    const r = await db.first("UPDATE meta SET v = CAST(v AS INTEGER) + 1 WHERE k='order' RETURNING v");
    return Number(r.v);
  }
  async function releaseDue(c) {
    if (c.now - state.lastRelease < 20_000) return;
    state.lastRelease = c.now;
    const due = await db.all("SELECT id FROM letters WHERE status='sealed' AND release_day <= ?", c.day);
    for (const { id } of due) {
      await db.run("UPDATE letters SET status='published', pub_order=? WHERE id=? AND status='sealed'", await nextOrder(), id);
    }
  }
  const cardOf = (r) => ({
    id: r.id, ref: refOf(r.id), title: r.title, excerpt: excerpt(r.body), category: r.category,
    day: r.published_day, echo: !!r.echo_of, example: !!r.demo, words: wordCount(r.body),
  });
  const CARD_COLS = 'id, title, body, category, published_day, echo_of, demo';

  async function uniqueId(table) {
    for (let i = 0; i < 6; i++) {
      const id = randomId(8);
      if (!(await db.first(`SELECT 1 x FROM ${table} WHERE id=?`, id))) return id;
    }
    throw new Error('id space exhausted');
  }

  // ---------- public routes ----------
  route('GET', '/api/health', 'public', async () => json({ ok: true }));

  route('GET', '/api/build', 'public', async () => json(env.buildManifest ? await env.buildManifest() : { note: 'No manifest available in this runtime.' }));

  route('GET', '/api/config', 'public', async (c) => {
    const S = await settings();
    const categories = await db.all('SELECT slug,label,blurb,color FROM categories WHERE active=1 ORDER BY sort, label');
    const collections = await db.all('SELECT slug,title,blurb,color FROM collections WHERE active=1 ORDER BY sort');
    return json({
      categories, collections, today: c.day,
      limits: {
        titleMax: S.max_title_chars, bodyMin: S.min_letter_chars, bodyMax: S.max_letter_chars,
        responseMax: S.max_response_chars, capsuleMaxYears: S.max_capsule_years,
      },
      quickResponses: QUICK_RESPONSES,
      reportReasons: REPORT_REASONS.map(([value, label]) => ({ value, label })),
      resources: CRISIS_RESOURCES,
      exampleLabels: !!S.show_example_labels,
    });
  });

  route('POST', '/api/challenge', 'public', async (c) => json(await issueChallenge(c)));

  // "Something lighter": gratitude, hope and love, never letters flagged for care. Any other mood value is ignored.
  const moodSql = (mood) => (mood === 'light'
    ? { sql: ` AND care=0 AND category IN (${LIGHT_CATEGORIES.map(() => '?').join(',')})`, args: [...LIGHT_CATEGORIES] }
    : { sql: '', args: [] });

  route('GET', '/api/letters', 'public', async (c) => {
    await releaseDue(c);
    const q = c.url.searchParams;
    const limitN = Math.min(Math.max(parseInt(q.get('limit') || '12', 10) || 12, 1), 24);
    const cat = q.get('cat');
    const mood = moodSql(q.get('mood'));
    const text = (q.get('q') || '').slice(0, 80);
    const before = parseInt(q.get('before') || '0', 10) || 0;
    if (text.trim()) {
      const words = (text.match(/[\p{L}\p{N}]+/gu) || []).slice(0, 6);
      if (!words.length) return json({ items: [], next: null });
      const match = words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`).join(' ');
      const args = [match];
      let sql = `SELECT l.id, l.title, l.body, l.category, l.published_day, l.echo_of, l.demo FROM letters_fts f JOIN letters l ON l.seq=f.rowid WHERE letters_fts MATCH ? AND l.status='published'`;
      if (cat) { sql += ' AND l.category=?'; args.push(cat); }
      if (mood.sql) { sql += mood.sql.replaceAll('care=0', 'l.care=0').replaceAll('category IN', 'l.category IN'); args.push(...mood.args); }
      sql += ' ORDER BY rank LIMIT ?';
      args.push(limitN);
      const rows = await db.all(sql, ...args);
      return json({ items: rows.map(cardOf), next: null });
    }
    const args = [];
    let sql = `SELECT ${CARD_COLS}, pub_order FROM letters WHERE status='published'`;
    if (cat) { sql += ' AND category=?'; args.push(cat); }
    if (mood.sql) { sql += mood.sql; args.push(...mood.args); }
    if (before) { sql += ' AND pub_order < ?'; args.push(before); }
    sql += ' ORDER BY pub_order DESC LIMIT ?';
    args.push(limitN + 1);
    const rows = await db.all(sql, ...args);
    const more = rows.length > limitN;
    const page = rows.slice(0, limitN);
    return json({ items: page.map(cardOf), next: more ? page[page.length - 1].pub_order : null });
  });

  route('GET', '/api/letters/random', 'public', async (c) => {
    await releaseDue(c);
    const exclude = (c.url.searchParams.get('exclude') || '').split(',').filter((x) => ID_RE.test(x)).slice(0, 40);
    const mood = moodSql(c.url.searchParams.get('mood'));
    // A reader can also ask for one category. The slug is checked against a strict pattern, then bound as a parameter.
    const catSlug = c.url.searchParams.get('cat') || '';
    if (/^[a-z]{2,20}$/.test(catSlug)) { mood.sql += ' AND category=?'; mood.args.push(catSlug); }
    const bounds = await db.first(`SELECT MIN(pub_order) lo, MAX(pub_order) hi, COUNT(*) n FROM letters WHERE status='published'${mood.sql}`, ...mood.args);
    if (!bounds || !bounds.n) return json({ id: null });
    const ph = exclude.length ? ` AND id NOT IN (${exclude.map(() => '?').join(',')})` : '';
    // O(1) random pick: random point in the pub_order range, take the next published letter.
    const span = bounds.hi - bounds.lo + 1;
    const r = bounds.lo + Math.floor((crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32) * span);
    let row = await db.first(`SELECT id FROM letters WHERE status='published'${mood.sql} AND pub_order >= ?${ph} ORDER BY pub_order LIMIT 1`, ...mood.args, r, ...exclude);
    if (!row) row = await db.first(`SELECT id FROM letters WHERE status='published'${mood.sql}${ph} ORDER BY pub_order LIMIT 1`, ...mood.args, ...exclude);
    if (!row) row = await db.first(`SELECT id FROM letters WHERE status='published'${mood.sql} ORDER BY pub_order LIMIT 1`, ...mood.args);
    return json({ id: row ? row.id : null });
  });

  async function letterOfTheDay(c) {
    await releaseDue(c);
    const valid = `l.status='published' AND l.care=0 AND l.allow_feature=1`;
    let row = await db.first(`SELECT l.id FROM daily d JOIN letters l ON l.id=d.letter_id WHERE d.day=? AND ${valid}`, c.day);
    if (row) return row.id;
    await db.run('DELETE FROM daily WHERE day=?', c.day);
    const since = dayOf(c.now - 90 * 86400_000);
    const eligible = `status='published' AND care=0 AND allow_feature=1 AND LENGTH(body) >= 200
         AND id NOT IN (SELECT letter_id FROM daily WHERE day >= ?)
         AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.target_type='letter' AND r.target_id=letters.id AND r.status='open')`;
    // Hand-picked letters first. When none of them is left to show, fall back to any eligible letter.
    let rows = await db.all(`SELECT id FROM letters WHERE id IN (SELECT letter_id FROM curated) AND ${eligible} ORDER BY pub_order`, since);
    if (!rows.length) rows = await db.all(`SELECT id FROM letters WHERE ${eligible} ORDER BY pub_order`, since);
    if (!rows.length) return null;
    const h = await hmacHex(secret, `lotd:${c.day}`);
    const pick = rows[parseInt(h.slice(0, 8), 16) % rows.length].id;
    await db.run('INSERT OR IGNORE INTO daily(day, letter_id) VALUES(?,?)', c.day, pick);
    row = await db.first('SELECT letter_id FROM daily WHERE day=?', c.day);
    return row ? row.letter_id : pick;
  }

  route('GET', '/api/letters/today', 'public', async (c) => {
    const id = await letterOfTheDay(c);
    if (!id) return json({ letter: null });
    const r = await db.first(`SELECT ${CARD_COLS} FROM letters WHERE id=?`, id);
    return json({ letter: cardOf(r), day: c.day });
  });

  route('GET', '/api/letters/:id', 'public (author-token optional)', async (c) => {
    await releaseDue(c);
    const id = c.params.id;
    need(ID_RE.test(id), 404, 'not_found', 'This letter isn’t here.');
    const r = await db.first(
      `SELECT id, title, body, category, status, published_day, release_day, responses_enabled, care, echo_of, echo_root, demo, author_hash FROM letters WHERE id=?`, id);
    need(r, 404, 'not_found', 'This letter isn’t here anymore.');
    const tok = tokenHeader(c);
    const mine = !!(tok && safeEqual(await authorHash(tok), r.author_hash));
    if (r.status === 'removed') throw new HttpError(404, 'removed', 'This letter was taken down by a moderator.');
    if (r.status !== 'published' && !mine) throw new HttpError(404, 'not_found', 'This letter isn’t here.');
    let echoOf = null;
    if (r.echo_of) {
      const p = await db.first("SELECT id, title, category FROM letters WHERE id=? AND status='published'", r.echo_of);
      echoOf = p ? { id: p.id, ref: refOf(p.id), title: p.title, category: p.category, state: 'ok' } : { id: r.echo_of, ref: refOf(r.echo_of), state: 'gone' };
    }
    const root = r.echo_root || r.id;
    const kin = await db.first("SELECT COUNT(*) n FROM letters WHERE status='published' AND echo_root=? AND id<>?", root, r.id);
    const inChain = !!r.echo_of || kin.n > 0;
    const responses = r.responses_enabled && r.status === 'published'
      ? await db.all("SELECT id, kind, body, published_day, demo FROM responses WHERE letter_id=? AND status='published' ORDER BY seq", id)
      : [];
    const reads = mine ? ((await db.first('SELECT n FROM letter_reads WHERE letter_id=?', id))?.n ?? 0) : undefined;
    const echoes = mine ? (await db.first("SELECT COUNT(*) n FROM letters WHERE echo_of=? AND status='published'", id)).n : undefined;
    return json({
      letter: {
        id: r.id, ref: refOf(r.id), title: r.title, body: r.body, category: r.category, day: r.published_day,
        status: mine ? r.status : 'published', releaseDay: mine ? r.release_day : null,
        responsesEnabled: !!r.responses_enabled, care: !!r.care, example: !!r.demo, words: wordCount(r.body),
        echoOf, inChain, mine, ...(mine ? { reads, echoes } : {}),
      },
      responses: responses.map((x) => ({ id: x.id, kind: x.kind, body: x.body, day: x.published_day, example: !!x.demo })),
    });
  });

  // A reader who has stayed on a letter long enough to read it tells us once. We add 1 to that letter's
  // counter and forget the request: no row per read, no time, no bucket, no letter id in the rate limiter.
  // The reply is identical whether or not anything was counted, so it can't be used to probe letters.
  route('POST', '/api/letters/:id/read', 'public', async (c) => {
    const id = c.params.id;
    need(ID_RE.test(id), 404, 'not_found', 'This letter isn’t here.');
    await limit(c, 'read', 240, 3600);
    const r = await db.first("SELECT id FROM letters WHERE id=? AND status='published'", id);
    if (r) await db.run('INSERT INTO letter_reads(letter_id,n) VALUES(?,1) ON CONFLICT(letter_id) DO UPDATE SET n=n+1', id);
    return json({ ok: true });
  });

  // For the writer only: how many people have read it, plus its current state. Needs the letter's own token.
  route('GET', '/api/letters/:id/status', 'author-token', async (c) => {
    await releaseDue(c);
    const id = c.params.id;
    need(ID_RE.test(id), 404, 'not_found', 'This letter isn’t here.');
    const tok = tokenHeader(c);
    need(tok, 401, 'unauthorised', 'Only the person who wrote this letter can see this.');
    const r = await db.first('SELECT status, release_day, author_hash FROM letters WHERE id=?', id);
    need(r && safeEqual(await authorHash(tok), r.author_hash), 404, 'not_found', 'This letter isn’t here.');
    const reads = (await db.first('SELECT n FROM letter_reads WHERE letter_id=?', id))?.n ?? 0;
    const resp = await db.first("SELECT COUNT(*) n FROM responses WHERE letter_id=? AND status='published'", id);
    const ech = await db.first("SELECT COUNT(*) n FROM letters WHERE echo_of=? AND status='published'", id);
    return json({ status: r.status, releaseDay: r.release_day, reads, responses: resp.n, echoes: ech.n });
  });

  route('GET', '/api/letters/:id/echoes', 'public', async (c) => {
    const id = c.params.id;
    need(ID_RE.test(id), 404, 'not_found', 'This letter isn’t here.');
    const r = await db.first("SELECT id, echo_root FROM letters WHERE id=? AND status='published'", id);
    need(r, 404, 'not_found', 'This letter isn’t here.');
    const rootId = r.echo_root || r.id;
    const rootRow = await db.first("SELECT id, title FROM letters WHERE id=? AND status='published'", rootId);
    const rows = await db.all(
      `SELECT ${CARD_COLS} FROM letters WHERE status='published' AND (id=? OR echo_root=?) ORDER BY pub_order LIMIT 30`, rootId, rootId);
    return json({
      root: rootRow ? { id: rootRow.id, ref: refOf(rootRow.id), state: 'ok' } : { id: rootId, ref: refOf(rootId), state: 'gone' },
      items: rows.map((x) => ({ ...cardOf(x), current: x.id === id })),
    });
  });

  route('GET', '/api/collections/:slug', 'public', async (c) => {
    await releaseDue(c);
    const col = await db.first('SELECT slug,title,blurb,color,categories,keywords FROM collections WHERE slug=? AND active=1', c.params.slug);
    need(col, 404, 'not_found', 'That collection isn’t here.');
    const cats = JSON.parse(col.categories);
    const kws = JSON.parse(col.keywords);
    const match = kws.map((k) => `"${String(k).replace(/"/g, '')}"`).join(' OR ');
    const week = Math.floor(c.now / (7 * 86400_000));
    const catPh = cats.map(() => '?').join(',') || "''";
    let sql = `SELECT ${CARD_COLS} FROM letters WHERE status='published' AND care=0 AND allow_feature=1 AND (category IN (${catPh})`;
    const args = [...cats];
    if (match) { sql += ' OR seq IN (SELECT rowid FROM letters_fts WHERE letters_fts MATCH ?)'; args.push(match); }
    // Weekly pseudo-shuffle: stable within a week, never ranked by popularity.
    sql += ') ORDER BY ((seq * 7919 + ?) % 10007) LIMIT 24';
    args.push(week);
    const rows = await db.all(sql, ...args);
    return json({ collection: { slug: col.slug, title: col.title, blurb: col.blurb, color: col.color }, items: rows.map(cardOf) });
  });

  route('POST', '/api/lookup', 'public', async (c) => {
    const b = await readBody(c);
    const ids = (Array.isArray(b.ids) ? b.ids : []).filter((x) => typeof x === 'string' && ID_RE.test(x)).slice(0, 60);
    if (!ids.length) return json({ items: [] });
    const rows = await db.all(`SELECT ${CARD_COLS} FROM letters WHERE status='published' AND id IN (${ids.map(() => '?').join(',')})`, ...ids);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return json({ items: ids.map((id) => (byId.has(id) ? { ...cardOf(byId.get(id)), state: 'ok' } : { id, ref: refOf(id), state: 'gone' })) });
  });

  // ---------- writing ----------
  route('POST', '/api/letters', 'public + proof-of-work', async (c) => {
    const S = await settings();
    await limit(c, 'letter-h', S.rl_letter_hour, 3600, 'You’ve sent a few letters recently. Give it a little while before the next one.');
    await limit(c, 'letter-d', S.rl_letter_day, 86400, 'That’s plenty for today. Come back tomorrow.');
    const b = await readBody(c);
    await verifyPow(c, b.pow);
    const title = b.title == null || b.title === '' ? '' : cleanText(b.title, { multiline: false, max: S.max_title_chars });
    need(title !== null, 422, 'bad_title', `Titles can be up to ${S.max_title_chars} characters.`);
    const body = cleanText(b.body, { max: S.max_letter_chars });
    need(body !== null, 422, 'bad_body', `Letters can be up to ${S.max_letter_chars.toLocaleString('en')} characters.`);
    const cat = await db.first('SELECT slug FROM categories WHERE slug=? AND active=1', String(b.category));
    need(cat, 422, 'bad_category', 'Please choose a category (or “Other”).');
    need(typeof b.authorToken === 'string' && TOKEN_RE.test(b.authorToken), 400, 'bad_token', 'Something went wrong on this device. Please reload and try again.');
    let echoOf = null; let echoRoot = null;
    if (b.echoOf != null && b.echoOf !== '') {
      need(typeof b.echoOf === 'string' && ID_RE.test(b.echoOf), 422, 'bad_echo', 'That letter can’t be echoed.');
      const p = await db.first("SELECT id, echo_root FROM letters WHERE id=? AND status='published'", b.echoOf);
      need(p, 404, 'echo_gone', 'The letter you wanted to answer isn’t here anymore. You can still publish yours on its own.');
      echoOf = p.id; echoRoot = p.echo_root || p.id;
    }
    let releaseDay = null;
    if (b.releaseDay != null && b.releaseDay !== '') {
      need(isRealDay(b.releaseDay), 422, 'bad_release', 'Pick a real date for the time capsule.');
      need(b.releaseDay > c.day, 422, 'bad_release', 'A time capsule needs a date in the future.');
      need(b.releaseDay <= addYears(c.day, S.max_capsule_years), 422, 'bad_release', `Time capsules can be sealed for up to ${S.max_capsule_years} years.`);
      releaseDay = b.releaseDay;
    }
    const verdict = assess(`${title}\n${body}`, { minChars: S.min_letter_chars, holdLinks: !!S.hold_links, blockedTerms: S.blocked_terms });
    if (verdict.verdict === 'reject') throw new HttpError(422, 'rejected', verdict.message);
    const norm = `${title}\n${body}`.toLowerCase().replace(/\s+/g, ' ');
    const contentHash = await sha256Hex(norm);
    const dup = await db.first('SELECT 1 x FROM letters WHERE content_hash=?', contentHash);
    need(!dup, 409, 'duplicate', 'This exact letter has already been published.');

    const held = verdict.verdict === 'hold';
    const status = held ? 'held' : releaseDay ? 'sealed' : 'published';
    const id = await uniqueId('letters');
    const order = status === 'published' ? await nextOrder() : null;
    await db.run(
      `INSERT INTO letters(id,title,body,category,status,responses_enabled,allow_feature,care,echo_of,echo_root,author_hash,content_hash,published_day,release_day,pub_order,hold_reason,demo)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`,
      id, title, body, cat.slug, status, b.responsesEnabled === false ? 0 : 1, b.allowFeature === false ? 0 : 1, verdict.care ? 1 : 0,
      echoOf, echoRoot, await authorHash(b.authorToken), contentHash, c.day, releaseDay, order, held ? verdict.reasons.join(',') : '');
    return json({
      id, ref: refOf(id), status, care: verdict.care, releaseDay,
      message: held ? HOLD_MESSAGE : releaseDay ? `Sealed. It will quietly appear on ${releaseDay}.` : 'Your letter is out in the world.',
    }, 201);
  });

  route('PATCH', '/api/letters/:id', 'author-token', async (c) => {
    const tok = tokenHeader(c);
    need(tok, 401, 'unauthorised', 'Only the person who wrote this letter can change it.');
    const r = await db.first('SELECT id, author_hash FROM letters WHERE id=?', c.params.id);
    need(r && safeEqual(await authorHash(tok), r.author_hash), 404, 'not_found', 'This letter isn’t here, or it isn’t yours.');
    const b = await readBody(c);
    need(typeof b.responsesEnabled === 'boolean', 422, 'bad_request', 'Nothing to change.');
    await db.run('UPDATE letters SET responses_enabled=? WHERE id=?', b.responsesEnabled ? 1 : 0, r.id);
    return json({ ok: true, responsesEnabled: b.responsesEnabled });
  });

  route('DELETE', '/api/letters/:id', 'author-token', async (c) => {
    const tok = tokenHeader(c);
    need(tok, 401, 'unauthorised', 'Only the person who wrote this letter can delete it.');
    const r = await db.first('SELECT id, author_hash FROM letters WHERE id=?', c.params.id);
    need(r && safeEqual(await authorHash(tok), r.author_hash), 404, 'not_found', 'This letter isn’t here, or it isn’t yours.');
    await db.run("DELETE FROM reports WHERE (target_type='letter' AND target_id=?) OR (target_type='response' AND target_id IN (SELECT id FROM responses WHERE letter_id=?))", r.id, r.id);
    await db.run('DELETE FROM responses WHERE letter_id=?', r.id);
    await db.run('DELETE FROM daily WHERE letter_id=?', r.id);
    await db.run('DELETE FROM letters WHERE id=?', r.id);
    await db.scrub?.();
    return json({ ok: true });
  });

  route('POST', '/api/letters/:id/responses', 'public + proof-of-work', async (c) => {
    const S = await settings();
    await limit(c, 'response-h', S.rl_response_hour, 3600, 'That’s a lot of kindness in a short time. Pause a moment and try again later.');
    const b = await readBody(c);
    await verifyPow(c, b.pow);
    need(typeof b.authorToken === 'string' && TOKEN_RE.test(b.authorToken), 400, 'bad_token', 'Something went wrong on this device. Please reload and try again.');
    const l = await db.first("SELECT id, responses_enabled FROM letters WHERE id=? AND status='published'", c.params.id);
    need(l, 404, 'not_found', 'This letter isn’t here.');
    need(l.responses_enabled, 403, 'responses_off', 'The person who wrote this letter chose not to receive responses.');
    let kind; let text;
    if (b.kind === 'quick') {
      need(QUICK_RESPONSES.includes(b.body), 422, 'bad_response', 'Pick one of the quick responses, or write your own.');
      kind = 'quick'; text = b.body;
    } else {
      kind = 'text';
      text = cleanText(b.body, { max: S.max_response_chars });
      need(text !== null && [...text].length >= 2, 422, 'bad_response', `A response can be 2 to ${S.max_response_chars} characters.`);
    }
    let status = 'published'; let reason = ''; let contentHash;
    if (kind === 'text') {
      const v = assess(text, { minChars: 2, holdLinks: !!S.hold_links, blockedTerms: S.blocked_terms });
      if (v.verdict === 'reject') throw new HttpError(422, 'rejected', v.message);
      if (v.verdict === 'hold') { status = 'held'; reason = v.reasons.join(','); }
      const hash = await sha256Hex(`${l.id}|${text.toLowerCase().replace(/\s+/g, ' ')}`);
      const dup = await db.first('SELECT 1 x FROM responses WHERE content_hash=?', hash);
      need(!dup, 409, 'duplicate', 'You (or someone) already said exactly that here.');
      contentHash = hash;
    } else {
      contentHash = await sha256Hex(`quick|${randomId(8)}`);
    }
    const id = await uniqueId('responses');
    await db.run(
      'INSERT INTO responses(id,letter_id,kind,body,status,author_hash,content_hash,published_day,hold_reason,demo) VALUES(?,?,?,?,?,?,?,?,?,0)',
      id, l.id, kind, text, status, await authorHash(b.authorToken), contentHash, c.day, reason);
    return json({ id, status, message: status === 'held' ? HOLD_MESSAGE : 'Sent. Thank you for being kind.' }, 201);
  });

  route('DELETE', '/api/responses/:id', 'author-token (responder or letter author)', async (c) => {
    const tok = tokenHeader(c);
    need(tok, 401, 'unauthorised', 'Only the person who wrote this can remove it.');
    const r = await db.first('SELECT r.id, r.author_hash, l.author_hash AS letter_author FROM responses r JOIN letters l ON l.id=r.letter_id WHERE r.id=?', c.params.id);
    const h = await authorHash(tok);
    need(r && (safeEqual(h, r.author_hash) || safeEqual(h, r.letter_author)), 404, 'not_found', 'This response isn’t here, or it isn’t yours to remove.');
    await db.run("DELETE FROM reports WHERE target_type='response' AND target_id=?", r.id);
    await db.run('DELETE FROM responses WHERE id=?', r.id);
    await db.scrub?.();
    return json({ ok: true });
  });

  route('POST', '/api/reports', 'public + proof-of-work', async (c) => {
    const S = await settings();
    await limit(c, 'report-h', S.rl_report_hour, 3600);
    const b = await readBody(c);
    await verifyPow(c, b.pow);
    need(b.targetType === 'letter' || b.targetType === 'response', 422, 'bad_request', 'Nothing to report.');
    need(typeof b.targetId === 'string' && ID_RE.test(b.targetId), 422, 'bad_request', 'Nothing to report.');
    need(REPORT_REASONS.some(([v]) => v === b.reason), 422, 'bad_reason', 'Please choose a reason.');
    const note = b.note ? cleanText(String(b.note), { max: 300 }) : '';
    need(note !== null, 422, 'bad_note', 'Notes can be up to 300 characters.');
    const t = b.targetType === 'letter'
      ? await db.first("SELECT id, status FROM letters WHERE id=? AND status IN ('published','sealed')", b.targetId)
      : await db.first("SELECT id, status FROM responses WHERE id=? AND status='published'", b.targetId);
    need(t, 404, 'not_found', 'That’s already gone.');
    const n = await hit(c, `report:${b.targetType}:${b.targetId}`, 86400);
    if (n > 1) return json({ ok: true, duplicate: true, message: 'Thank you. We already have your report.' });
    await db.run('INSERT INTO reports(target_type,target_id,reason,note,created_day) VALUES(?,?,?,?,?)', b.targetType, b.targetId, b.reason, note, c.day);
    const open = await db.first("SELECT COUNT(*) n FROM reports WHERE target_type=? AND target_id=? AND status='open'", b.targetType, b.targetId);
    if (SEVERE_REASONS.has(b.reason) || open.n >= S.auto_hold_reports) {
      if (b.targetType === 'letter') await db.run("UPDATE letters SET status='held', hold_reason=? WHERE id=? AND status='published'", `reported:${b.reason}`, b.targetId);
      else await db.run("UPDATE responses SET status='held', hold_reason=? WHERE id=? AND status='published'", `reported:${b.reason}`, b.targetId);
    }
    return json({ ok: true, message: 'Thank you. A person will take a look.' }, 201);
  });

  // ---------- private library (ciphertext only) ----------
  const BLOB_RE = /^v\d{1,2}\.[A-Za-z0-9_-]{40,}$/;
  async function libraryAuth(c) {
    const h = c.req.headers.get('authorization') || '';
    const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(h);
    if (!m) throw new HttpError(401, 'unauthorised', 'Not found.');
    return libraryHash(m[1]);
  }
  route('GET', '/api/library', 'library-token', async (c) => {
    const S = await settings();
    await limit(c, 'library', S.rl_library_hour, 3600);
    const ah = await libraryAuth(c);
    const row = await db.first('SELECT version, blob FROM library WHERE auth_hash=?', ah);
    need(row, 404, 'not_found', 'Not found.');
    return json({ version: row.version, blob: row.blob });
  });
  route('PUT', '/api/library', 'library-token', async (c) => {
    const S = await settings();
    await limit(c, 'library', S.rl_library_hour, 3600);
    const ah = await libraryAuth(c);
    const b = await readBody(c, 800 * 1024);
    need(Number.isInteger(b.version) && b.version >= 0, 422, 'bad_request', 'Bad request.');
    need(typeof b.blob === 'string' && b.blob.length <= 700_000 && BLOB_RE.test(b.blob), 422, 'bad_blob', 'Bad request.');
    if (b.version === 0) {
      const exists = await db.first('SELECT version, blob FROM library WHERE auth_hash=?', ah);
      if (exists) return json({ error: 'conflict', version: exists.version, blob: exists.blob }, 409);
      await limit(c, 'library-create', S.rl_library_create_day, 86400, 'Too many new backups from here today.');
      const total = await db.first('SELECT COUNT(*) n FROM library');
      need(total.n < S.max_libraries, 503, 'full', 'Backups are full right now. Your library still works on this device.');
      await db.run('INSERT INTO library(auth_hash,version,blob,updated_day) VALUES(?,1,?,?)', ah, b.blob, c.day);
      return json({ version: 1 }, 201);
    }
    const r = await db.run('UPDATE library SET version=version+1, blob=?, updated_day=? WHERE auth_hash=? AND version=?', b.blob, c.day, ah, b.version);
    if (!r.changes) {
      const cur = await db.first('SELECT version, blob FROM library WHERE auth_hash=?', ah);
      need(cur, 404, 'not_found', 'Not found.');
      return json({ error: 'conflict', version: cur.version, blob: cur.blob }, 409);
    }
    return json({ version: b.version + 1 });
  });
  route('DELETE', '/api/library', 'library-token', async (c) => {
    const S = await settings();
    await limit(c, 'library', S.rl_library_hour, 3600);
    const ah = await libraryAuth(c);
    await db.run('DELETE FROM library WHERE auth_hash=?', ah);
    return json({ ok: true });
  });

  // ---------- admin (separate module, session-cookie protected) ----------
  registerAdmin({
    route, db, env, secret, settings, bustSettings, limit, hit, need, readBody, nextOrder, now,
  });

  // ---------- dispatcher ----------
  function matchRoute(method, path) {
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = r.regex.exec(path);
      if (m) {
        const params = {};
        r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
        return { r, params };
      }
    }
    return null;
  }

  async function handle(req, { ip = '0.0.0.0' } = {}) {
    const t0 = Date.now();
    const url = new URL(req.url);
    const method = req.method.toUpperCase();
    let status = 500; let pattern = 'unmatched';
    let res;
    try {
      const ts = now();
      const c = { req, url, ip, now: ts, day: dayOf(ts), params: {} };
      if (method !== 'GET' && method !== 'HEAD') {
        const origin = req.headers.get('origin');
        if (origin) {
          let ok = origin === env.PUBLIC_ORIGIN;
          try { ok = ok || new URL(origin).host === url.host; } catch { ok = false; }
          if (!ok) throw new HttpError(403, 'bad_origin', 'Cross-site requests aren’t allowed.');
        }
      }
      const m = matchRoute(method === 'HEAD' ? 'GET' : method, url.pathname);
      if (!m) {
        const other = routes.some((r) => r.regex.test(url.pathname));
        throw new HttpError(other ? 405 : 404, other ? 'method_not_allowed' : 'not_found', 'Not found.');
      }
      pattern = `${m.r.method} ${m.r.pattern}`;
      c.params = m.params;
      c.access = m.r.access;
      res = await m.r.handler(c);
    } catch (e) {
      if (e instanceof HttpError) {
        const headers = e.extra.retryAfter ? { 'retry-after': String(e.extra.retryAfter) } : {};
        res = json({ error: e.code, message: e.message }, e.status, headers);
      } else {
        // Never leak internals or request data. Log only the error class.
        log({ level: 'error', route: pattern, err: e && e.constructor ? e.constructor.name : 'Error' });
        res = json({ error: 'server_error', message: 'Something went wrong on our side. Please try again.' }, 500);
      }
    }
    status = res.status;
    log({ route: pattern, status, ms: Date.now() - t0 });
    return res;
  }

  handle.routes = routes.map((r) => ({ method: r.method, pattern: r.pattern, access: r.access }));
  handle.settings = settings;
  handle.db = db;
  return handle;
}
