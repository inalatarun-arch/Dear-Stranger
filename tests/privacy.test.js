// PRIVACY & SECURITY TESTS
//
// These tests do not just check that the UI hides things. They attack the running
// application the way an operator, a curious admin, or a database thief would, and
// assert that the private data is not there to be found.

import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeApp, LONG, randomToken, ADMIN_SECRET, adminHash } from './helpers.js';
import {
  newSecret, deriveKeys, encryptLibrary, decryptLibrary, encodeRecoveryKey, b64u, newAnonToken,
} from '../public/js/crypto.js';
import { hotp, verifyTotp, base32Decode } from '../server/admin.js';
import { startServer } from '../server/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const withApp = (name, fn, opts) => test(name, async () => {
  const t = await makeApp(opts);
  try { await fn(t); } finally { await t.close(); }
});

/** Everything on disk that SQLite wrote for this database, as one buffer. */
function dbBytes(t) {
  t.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const parts = [];
  for (const f of readdirSync(t.dir)) parts.push(readFileSync(join(t.dir, f)));
  return Buffer.concat(parts);
}
const has = (buf, s) => buf.includes(Buffer.from(String(s)));

/** A full client session using the real client crypto: identity, library with a private draft, backup. */
async function clientBackup(t, { draft, savedId, writtenToken }) {
  const secret = newSecret();
  const { authToken, encKey } = await deriveKeys(secret);
  const lib = {
    v: 1,
    written: { AAAAAAAA: { token: writtenToken, title: 'private title', at: 1 } },
    saved: { [savedId]: { at: 1 } },
    responses: {},
    drafts: { d1: { title: 'Draft', body: draft, at: 1 } },
  };
  const blob = await encryptLibrary(encKey, lib, 1);
  const put = await t.call('PUT', '/api/library', { headers: { authorization: `Bearer ${authToken}` }, body: { version: 0, blob } });
  assert.equal(put.status, 201);
  return { secret, authToken, encKey, blob, lib, recovery: await encodeRecoveryKey(secret) };
}

// ---------------------------------------------------------------------------------------
// 1. WHAT THE SERVER STORES
// ---------------------------------------------------------------------------------------

withApp('schema allow-list: adding any column that could identify or link people must be a conscious decision', async (t) => {
  const tables = (await t.db.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'letters_fts%' ORDER BY name")).map((r) => r.name);
  assert.deepEqual(tables, ['admin_audit', 'categories', 'collections', 'curated', 'daily', 'letter_reads', 'letters', 'library', 'meta', 'pow_used', 'ratelimit', 'reports', 'responses', 'settings']);
  const cols = async (n) => (await t.db.all(`PRAGMA table_info(${n})`)).map((c) => c.name).sort();
  assert.deepEqual(await cols('letters'), ['allow_feature', 'author_hash', 'body', 'care', 'category', 'content_hash', 'demo', 'echo_of', 'echo_root', 'hold_reason', 'id', 'published_day', 'pub_order', 'release_day', 'responses_enabled', 'seq', 'status', 'title'].sort());
  assert.deepEqual(await cols('responses'), ['author_hash', 'body', 'content_hash', 'demo', 'hold_reason', 'id', 'kind', 'letter_id', 'published_day', 'seq', 'status'].sort());
  // letter_reads is one anonymous counter per letter: no reader, no time, nothing to join against.
  assert.deepEqual(await cols('letter_reads'), ['letter_id', 'n']);
  assert.deepEqual(await cols('library'), ['auth_hash', 'blob', 'updated_day', 'version']);
  assert.deepEqual(await cols('ratelimit'), ['bucket', 'n', 'win']);
  assert.deepEqual(await cols('reports'), ['created_day', 'id', 'note', 'reason', 'status', 'target_id', 'target_type']);
  for (const n of ['letters', 'responses', 'library', 'ratelimit', 'reports', 'admin_audit']) {
    for (const c of await cols(n)) assert.ok(!/(^|_)(ip|email|phone|name|user|device|agent|ua|fingerprint|session|account)(_|$)/i.test(c), `${n}.${c} looks identifying`);
  }
  // Timestamps are deliberately day-granular: no time-of-day to correlate with network logs.
  const row = await t.writeLetter({});
  const l = await t.db.first('SELECT published_day FROM letters WHERE id=?', row.json.id);
  assert.match(l.published_day, /^\d{4}-\d{2}-\d{2}$/);
});

withApp('NOTHING identifying reaches disk: IP address, tokens, recovery key, private draft — scanned byte-by-byte', async (t) => {
  const IP = '198.51.100.254';
  const DRAFT = 'PRIVATE-DRAFT-CANARY-8841-do-not-leak';
  const LETTER_TEXT = 'PUBLIC-LETTER-CANARY-5521';
  const savedId = 'ABCDEFGH';
  const letterToken = newAnonToken();
  const c = await clientBackup(t, { draft: DRAFT, savedId, writtenToken: letterToken });
  const w = await t.writeLetter({ body: LONG(LETTER_TEXT), authorToken: letterToken }, IP);
  assert.equal(w.status, 201);
  await t.call('POST', `/api/letters/${w.json.id}/responses`, { ip: IP, body: { kind: 'quick', body: 'I hear you.', authorToken: newAnonToken(), pow: await t.pow(IP) } });
  await t.call('GET', '/api/library', { ip: IP, headers: { authorization: `Bearer ${c.authToken}` } });
  await t.call('GET', `/api/letters/${w.json.id}`, { ip: IP, headers: { 'x-author-token': letterToken } });
  await t.call('POST', '/api/lookup', { ip: IP, body: { ids: [savedId, w.json.id] } });
  await t.call('GET', '/api/letters?q=canary', { ip: IP });

  const disk = dbBytes(t);
  // Public text IS stored (it must be displayed). Everything private is NOT.
  assert.ok(has(disk, LETTER_TEXT), 'sanity: public letters are stored in the clear — they are public by design');
  const forbidden = {
    'client IP': IP, 'private draft text': DRAFT,
    'library auth token': c.authToken, 'recovery secret (b64u)': b64u.enc(c.secret), 'recovery secret (hex)': Buffer.from(c.secret).toString('hex'),
    'recovery key (formatted)': c.recovery, 'recovery key (unformatted)': c.recovery.replace(/-/g, ''),
    'letter author token (raw)': letterToken, 'saved letter id in plaintext next to the library': `"saved":{"${savedId}"`,
    'private library title': 'private title',
  };
  for (const [what, val] of Object.entries(forbidden)) assert.ok(!has(disk, val), `${what} must not be present anywhere in the database files`);
  // Logs
  const logText = JSON.stringify(t.logs);
  for (const [what, val] of Object.entries(forbidden)) assert.ok(!logText.includes(val), `${what} must not appear in logs`);
  assert.ok(t.logs.length > 0);
  for (const e of t.logs) assert.deepEqual(Object.keys(e).filter((k) => !['route', 'status', 'ms', 'level', 'err'].includes(k)), [], 'logs carry only route pattern, status and duration');
}, { file: true });

withApp('the server stores only ciphertext it cannot read; the key is not derivable from what the server holds', async (t) => {
  const c = await clientBackup(t, { draft: 'secret words', savedId: 'ZZZZZZZZ', writtenToken: newAnonToken() });
  const row = await t.db.first('SELECT auth_hash, blob, version FROM library');
  assert.equal(row.blob, c.blob);
  assert.ok(!row.blob.includes('secret'));
  assert.notEqual(row.auth_hash, c.authToken, 'server stores a hash, not the bearer token');
  assert.match(row.auth_hash, /^[0-9a-f]{64}$/);
  // Holding EVERYTHING the server holds (hash + blob) and brute-trying the obvious derivations gets nowhere:
  const stolen = [row.auth_hash, row.blob];
  for (const guess of stolen) {
    const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(guess.padEnd(32, '0').slice(0, 32)), 'AES-GCM', false, ['decrypt']);
    await assert.rejects(() => decryptLibrary(k, c.blob, 1));
  }
  // Only the legitimate key (re-derived from the recovery key on a new device) opens it.
  const { decodeRecoveryKey } = await import('../public/js/crypto.js');
  const fresh = await deriveKeys(await decodeRecoveryKey(c.recovery));
  assert.equal(fresh.authToken, c.authToken);
  assert.deepEqual(await decryptLibrary(fresh.encKey, row.blob, row.version), c.lib);
});

withApp('a malicious or compromised operator editing the database cannot forge or silently roll back a library', async (t) => {
  const c = await clientBackup(t, { draft: 'x', savedId: 'ZZZZZZZZ', writtenToken: newAnonToken() });
  const raw = b64u.dec(c.blob.slice(3)); raw[20] ^= 0xff;
  await assert.rejects(() => decryptLibrary(c.encKey, 'v1.' + b64u.enc(raw), 1), 'bit-flipped ciphertext is rejected');
  const v2 = await encryptLibrary(c.encKey, { ...c.lib, drafts: {} }, 2);
  await assert.rejects(() => decryptLibrary(c.encKey, c.blob, 2), 'an old blob replayed as version 2 is rejected');
  await assert.rejects(() => decryptLibrary(c.encKey, v2, 1), 'a new blob replayed as version 1 is rejected');
});

withApp('anonymous credentials are unlinkable: same token reused across purposes yields unrelated stored hashes', async (t) => {
  const reused = newAnonToken();
  const a = await t.writeLetter({ authorToken: reused, _salt: 'one' });
  const b = await t.writeLetter({ authorToken: newAnonToken(), _salt: 'two' });
  await t.call('PUT', '/api/library', { headers: { authorization: `Bearer ${reused}` }, body: { version: 0, blob: 'v1.' + 'A'.repeat(60) } });
  const hashes = [
    (await t.db.first('SELECT author_hash h FROM letters WHERE id=?', a.json.id)).h,
    (await t.db.first('SELECT author_hash h FROM letters WHERE id=?', b.json.id)).h,
    (await t.db.first('SELECT auth_hash h FROM library')).h,
  ];
  assert.equal(new Set(hashes).size, 3, 'letter hash, other letter hash and library hash are all different, even for a reused token');
  assert.ok(hashes.every((h) => /^[0-9a-f]{64}$/.test(h)));
});

withApp('IP-derived limiter buckets rotate daily and contain no IP', async (t) => {
  const IP = '203.0.113.99';
  await t.call('POST', '/api/challenge', { ip: IP });
  const day1 = (await t.db.all('SELECT bucket FROM ratelimit')).map((r) => r.bucket);
  t.clock.advanceDays(1);
  await t.call('POST', '/api/challenge', { ip: IP });
  const day2 = (await t.db.all('SELECT bucket FROM ratelimit')).map((r) => r.bucket);
  const added = day2.filter((b) => !day1.includes(b));
  assert.equal(added.length, 1, 'same IP, next day → a different, unlinkable bucket');
  // (a hex string can contain '203' by chance, so test the shape, not substrings)
  for (const b of day2) assert.match(b, /^[0-9a-f]{20}$/);
});

// ---------------------------------------------------------------------------------------
// 2. WHO CAN REACH THE PRIVATE LIBRARY
// ---------------------------------------------------------------------------------------

withApp('library access: no token, wrong token, admin session, another library — all refused, and refusals look alike', async (t) => {
  const A = await clientBackup(t, { draft: 'A-secret', savedId: 'AAAAAAAA', writtenToken: newAnonToken() });
  const { headers: adminHeaders } = await t.adminLogin();
  const attempts = [
    ['no credentials', {}],
    ['garbage bearer', { authorization: 'Bearer nope' }],
    ['right shape, wrong token', { authorization: `Bearer ${newAnonToken()}` }],
    ['the HASH of the real token (what a DB thief has)', { authorization: `Bearer ${(await t.db.first('SELECT auth_hash h FROM library')).h.slice(0, 43)}` }],
    ['author-token header instead', { 'x-author-token': newAnonToken() }],
    ['a valid ADMIN session', adminHeaders],
    ['admin session + a made-up library id', { ...adminHeaders, authorization: `Bearer ${newAnonToken()}` }],
  ];
  const seen = new Set();
  for (const [name, headers] of attempts) {
    const r = await t.call('GET', '/api/library', { headers });
    assert.ok([401, 404].includes(r.status), `${name} → ${r.status}`);
    assert.ok(!r.text.includes(A.blob), `${name} must not return the blob`);
    seen.add(r.text.replace(/"message":"[^"]*"/, ''));
  }
  assert.ok(seen.size <= 2, 'error bodies do not reveal whether a library exists');
  assert.equal((await t.call('PUT', '/api/library', { headers: { authorization: `Bearer ${newAnonToken()}` }, body: { version: 1, blob: A.blob } })).status, 404);
  assert.equal((await t.call('DELETE', '/api/library', { headers: adminHeaders })).status, 401, 'admin cannot delete libraries either');
  assert.equal((await t.call('GET', '/api/library', { headers: { authorization: `Bearer ${A.authToken}` } })).status, 200, 'the real holder still can');
});

withApp('library concurrency & validation: stale versions get a 409 with current ciphertext; junk is refused', async (t) => {
  const c = await clientBackup(t, { draft: 'x', savedId: 'ZZZZZZZZ', writtenToken: newAnonToken() });
  const h = { authorization: `Bearer ${c.authToken}` };
  const next = await encryptLibrary(c.encKey, c.lib, 2);
  assert.equal((await t.call('PUT', '/api/library', { headers: h, body: { version: 1, blob: next } })).json.version, 2);
  const stale = await t.call('PUT', '/api/library', { headers: h, body: { version: 1, blob: next } });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.version, 2);
  assert.equal((await t.call('PUT', '/api/library', { headers: h, body: { version: 0, blob: next } })).status, 409, 'cannot "re-create" over an existing library');
  for (const blob of ['plain text secrets', 'v1.short', 'v1.' + '!'.repeat(80), 123, null]) {
    assert.equal((await t.call('PUT', '/api/library', { headers: h, body: { version: 2, blob } })).status, 422);
  }
  assert.equal((await t.call('PUT', '/api/library', { headers: h, body: { version: 2, blob: 'v1.' + 'A'.repeat(710_000) } })).status, 422, 'over the 512 KiB blob cap');
  assert.equal((await t.call('PUT', '/api/library', { headers: h, body: { version: 2, blob: 'v1.' + 'A'.repeat(900_000) } })).status, 413, 'over the request cap');
  assert.equal((await t.call('DELETE', '/api/library', { headers: h })).status, 200);
  assert.equal((await t.call('GET', '/api/library', { headers: h })).status, 404);
});

withApp('there is no route that lists, searches or enumerates libraries or identities', async (t) => {
  const routes = t.app.routes;
  for (const r of routes) {
    assert.ok(!/user|account|identit|profile|session-list|export/i.test(r.pattern), `suspicious route ${r.method} ${r.pattern}`);
    if (/library/.test(r.pattern)) {
      assert.equal(r.pattern, '/api/library');
      assert.equal(r.access, 'library-token', 'library routes accept only the bearer token');
    }
  }
  assert.ok(routes.every((r) => /^(public|author-token|library-token|admin-)/.test(r.access)), 'every route declares who may call it');
  for (const r of routes.filter((x) => x.pattern.startsWith('/admin/api'))) assert.match(r.access, /^admin-(session|login)$/);
  for (const p of ['/admin/api/library', '/admin/api/users', '/admin/api/export', '/admin/api/impersonate', '/api/users', '/api/library/all']) {
    for (const m of ['GET', 'POST']) assert.equal((await t.call(m, p, { body: m === 'POST' ? {} : undefined, headers: (await t.adminLogin()).headers })).status, 404, `${m} ${p}`);
  }
});

test('source audit: the admin module cannot read private columns or tables', () => {
  const admin = readFileSync(join(ROOT, 'server/admin.js'), 'utf8');
  const sqlLines = admin.split('\n').filter((l) => !/^\s*\/\//.test(l)).filter((l) => /\b(SELECT|UPDATE|INSERT|DELETE)\b/.test(l));
  assert.ok(sqlLines.length > 10);
  for (const l of sqlLines) {
    assert.ok(!/author_hash|content_hash|auth_hash/.test(l), `admin SQL touches a private column: ${l.trim()}`);
    assert.ok(!/SELECT\s+\*/i.test(l), `admin SQL uses SELECT *: ${l.trim()}`);
    if (/\blibrary\b/.test(l)) assert.match(l, /COUNT\(\*\) n FROM library/, 'admin may only COUNT libraries');
  }
  assert.ok(!/blob/.test(admin.replace(/\/\/.*$/gm, '')), 'admin code never mentions the encrypted blob');
});

withApp('admin consoles return no hashes, tokens, blobs or private text on any route', async (t) => {
  const c = await clientBackup(t, { draft: 'DRAFT-IN-ADMIN-TEST', savedId: 'ABCDEFGH', writtenToken: newAnonToken() });
  const pub = await t.writeLetter({ _salt: 'admin-scan' });
  const held = await t.writeLetter({ body: LONG('h') + ' see www.example.com', _salt: 'held' }, '10.9.0.1');
  await t.call('POST', `/api/letters/${pub.json.id}/responses`, { body: { kind: 'text', body: 'Warm thoughts.', authorToken: newAnonToken(), pow: await t.pow() } });
  const { headers } = await t.adminLogin();
  const secrets = [
    ...(await t.db.all('SELECT author_hash h FROM letters UNION SELECT author_hash FROM responses UNION SELECT content_hash FROM letters UNION SELECT auth_hash FROM library')).map((r) => r.h),
    c.blob, c.authToken, b64u.enc(c.secret), 'DRAFT-IN-ADMIN-TEST', pub.authorToken, held.authorToken,
  ];
  const adminGets = t.app.routes.filter((r) => r.method === 'GET' && r.pattern.startsWith('/admin/api'));
  assert.ok(adminGets.length >= 6);
  for (const r of adminGets) {
    const res = await t.call('GET', r.pattern, { headers });
    assert.equal(res.status, 200, r.pattern);
    for (const s of secrets) assert.ok(!res.text.includes(s), `${r.pattern} leaked a private value`);
  }
  const ov = (await t.call('GET', '/admin/api/overview', { headers })).json;
  assert.equal(ov.encryptedBackups, 1, 'the only fact about libraries is how many opaque rows exist');
  const pubRoutes = t.app.routes.filter((r) => r.method === 'GET' && !r.pattern.includes(':') && r.pattern.startsWith('/api'));
  for (const r of pubRoutes) {
    const res = await t.call('GET', r.pattern.replace('/library', '/health'));
    for (const s of secrets) assert.ok(!res.text.includes(s), `${r.pattern} leaked a private value`);
  }
  for (const p of [`/api/letters/${pub.json.id}`, '/api/letters', '/api/letters/random', '/api/letters/today', `/api/letters/${pub.json.id}/echoes`, '/api/collections/never-said', '/api/config']) {
    const res = await t.call('GET', p);
    for (const s of secrets) assert.ok(!res.text.includes(s), `${p} leaked a private value`);
  }
});

withApp('moderation is least-privilege: the queue shows only held or reported public items', async (t) => {
  const quiet = await t.writeLetter({ body: LONG('QUIET-UNREPORTED-LETTER'), _salt: 'quiet' }, '10.8.0.1');
  const sealed = await t.writeLetter({ body: LONG('SEALED-CAPSULE-TEXT'), releaseDay: '2027-06-01', _salt: 'sealed' }, '10.8.0.2');
  const held = await t.writeLetter({ body: LONG('HELD-FOR-REVIEW') + ' write to me@example.com', _salt: 'held' }, '10.8.0.3');
  const { headers } = await t.adminLogin();
  const q = (await t.call('GET', '/admin/api/queue', { headers })).text;
  assert.ok(q.includes('HELD-FOR-REVIEW'));
  assert.ok(!q.includes('QUIET-UNREPORTED-LETTER'), 'unreported published letters are not in the moderator view');
  assert.ok(!q.includes('SEALED-CAPSULE-TEXT'), 'sealed time capsules are not in the moderator view');
  assert.ok(quiet && sealed && held);
  const ov = (await t.call('GET', '/admin/api/overview', { headers })).text;
  assert.ok(!ov.includes('QUIET-UNREPORTED') && !ov.includes('SEALED-CAPSULE'), 'overview contains no letter text at all');
});

// ---------------------------------------------------------------------------------------
// 3. ADMIN AUTHENTICATION
// ---------------------------------------------------------------------------------------

withApp('admin is disabled until a secret is configured; no default credentials exist', async (t) => {
  const t2 = await makeApp({ env: { ADMIN_SECRET_SHA256: undefined } });
  try {
    const r = await t2.call('POST', '/admin/api/login', { body: { secret: '' }, headers: { 'x-elsewhere-admin': '1' } });
    assert.equal(r.status, 503);
    assert.equal((await t2.call('GET', '/admin/api/overview', { headers: { 'x-elsewhere-admin': '1' } })).status, 503);
  } finally { await t2.close(); }
  for (const guess of ['', 'admin', 'password', 'elsewhere', 'changeme']) {
    assert.equal((await t.call('POST', '/admin/api/login', { body: { secret: guess }, headers: { 'x-elsewhere-admin': '1' }, ip: `10.7.0.${guess.length}` })).status, 401);
  }
});

withApp('admin session: header required, cookie hardened, tamper/expiry/logout all reject', async (t) => {
  const login = await t.adminLogin();
  assert.equal(login.r.status, 200);
  const sc = login.r.headers.get('set-cookie');
  assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/); assert.match(sc, /Path=\/admin/); assert.match(sc, /Max-Age=7200/);
  const cookie = login.headers.cookie;
  assert.equal((await t.call('GET', '/admin/api/overview', { headers: { cookie } })).status, 403, 'missing CSRF header');
  assert.equal((await t.call('GET', '/admin/api/overview', { headers: login.headers })).status, 200);
  assert.equal((await t.call('GET', '/admin/api/overview', { headers: { 'x-elsewhere-admin': '1', cookie: cookie.replace(/.$/, (c) => (c === '0' ? '1' : '0')) } })).status, 401, 'tampered signature');
  assert.equal((await t.call('POST', '/admin/api/queue/letter/AAAAAAAA/approve', { headers: { ...login.headers, origin: 'https://evil.example' } })).status, 403, 'cross-site origin');
  t.clock.t += 3 * 3600_000;
  assert.equal((await t.call('GET', '/admin/api/overview', { headers: login.headers })).status, 401, 'expired after 2h');
  t.clock.t -= 3 * 3600_000;
  assert.equal((await t.call('POST', '/admin/api/logout', { headers: login.headers })).status, 200);
  assert.equal((await t.call('GET', '/admin/api/overview', { headers: login.headers })).status, 401, 'revoked on logout');
});

withApp('admin brute force is throttled', async (t) => {
  let last;
  for (let i = 0; i < 12; i++) last = await t.call('POST', '/admin/api/login', { body: { secret: 'guess' + i }, headers: { 'x-elsewhere-admin': '1' } });
  assert.equal(last.status, 429);
  const right = await t.call('POST', '/admin/api/login', { body: { secret: ADMIN_SECRET }, headers: { 'x-elsewhere-admin': '1' } });
  assert.equal(right.status, 429, 'even the right secret is refused while locked out');
});

test('TOTP matches the RFC 6238 test vectors', async () => {
  const key = base32Decode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'); // ASCII "12345678901234567890"
  assert.equal(await hotp(key, Math.floor(59 / 30)), '287082');
  assert.equal(await hotp(key, Math.floor(1111111109 / 30)), '081804');
  assert.equal(await hotp(key, Math.floor(20000000000 / 30)), '353130');
  assert.equal(await verifyTotp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', '287082', 59_000), true);
  assert.equal(await verifyTotp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', '287082', 400_000), false);
});

withApp('with a TOTP secret set, a password alone is not enough', async (t) => {
  const totp = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const t2 = await makeApp({ env: { ADMIN_TOTP_SECRET: totp } });
  try {
    const H = { 'x-elsewhere-admin': '1' };
    assert.equal((await t2.call('POST', '/admin/api/login', { body: { secret: ADMIN_SECRET }, headers: H })).status, 401);
    assert.equal((await t2.call('POST', '/admin/api/login', { body: { secret: ADMIN_SECRET, code: '000000' }, headers: H })).status, 401);
    const code = await hotp(base32Decode(totp), Math.floor(t2.clock.now() / 30000));
    assert.equal((await t2.call('POST', '/admin/api/login', { body: { secret: ADMIN_SECRET, code }, headers: H })).status, 200);
  } finally { await t2.close(); }
  assert.notEqual(adminHash(ADMIN_SECRET), ADMIN_SECRET);
});

// ---------------------------------------------------------------------------------------
// 4. DELETION
// ---------------------------------------------------------------------------------------

withApp('deleted letters are physically erased from the database file (including the search index)', async (t) => {
  const CANARY = 'ERASE-ME-CANARY-7731zq';
  const w = await t.writeLetter({ title: CANARY + 'title', body: LONG(CANARY), _salt: CANARY });
  const resp = await t.call('POST', `/api/letters/${w.json.id}/responses`, { body: { kind: 'text', body: 'RESPONSE-CANARY-4410', authorToken: newAnonToken(), pow: await t.pow() } });
  assert.equal(resp.status, 201);
  assert.ok(has(dbBytes(t), CANARY), 'sanity: present before deletion');
  assert.equal((await t.db.first('PRAGMA secure_delete')).secure_delete, 1);
  assert.equal((await t.call('DELETE', `/api/letters/${w.json.id}`, { headers: { 'x-author-token': w.authorToken } })).status, 200);
  const disk = dbBytes(t);
  assert.ok(!has(disk, CANARY), 'letter text and title are gone from the file');
  assert.ok(!has(disk, 'RESPONSE-CANARY-4410'), 'responses are gone too');
  assert.equal((await t.call('GET', `/api/letters?q=${CANARY}`)).json.items.length, 0);
  assert.equal((await t.db.first("SELECT COUNT(*) n FROM letters_fts WHERE letters_fts MATCH 'canary'")).n, 0, 'search index is clean');
}, { file: true });

withApp('moderator removal also erases text from disk', async (t) => {
  const CANARY = 'REMOVED-BY-MOD-9902';
  const w = await t.writeLetter({ body: LONG(CANARY) + ' call 555 123 4567 89', _salt: CANARY });
  const { headers } = await t.adminLogin();
  await t.call('POST', `/admin/api/queue/letter/${w.json.id}/remove`, { headers });
  assert.ok(!has(dbBytes(t), CANARY));
}, { file: true });

// ---------------------------------------------------------------------------------------
// 5. WEB SURFACE: HEADERS, STATIC FILES, XSS, SECRETS IN THE REPO
// ---------------------------------------------------------------------------------------

test('HTTP server: strict CSP, no third-party origins, HSTS in production, no path traversal, no data exposure', async () => {
  const dataDir = join(ROOT, 'data-test-' + process.pid);
  const s = await startServer({ port: 0, dataDir, env: { NODE_ENV: 'production', SERVER_SECRET: 'ab'.repeat(32) } });
  try {
    const r = await fetch(`${s.url}/`);
    const csp = r.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.ok(!/unsafe-inline|unsafe-eval|https?:|\*/.test(csp), 'no inline/eval, no external hosts, no wildcards');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.match(r.headers.get('strict-transport-security'), /max-age=\d{7,}/);
    assert.match(r.headers.get('permissions-policy'), /camera=\(\)/);
    const api = await fetch(`${s.url}/api/config`);
    assert.equal(api.headers.get('cache-control'), 'no-store');
    assert.match(api.headers.get('content-security-policy'), /default-src 'none'/);
    for (const p of ['/../server/app.js', '/%2e%2e/server/app.js', '/..%2fpackage.json', '/data/elsewhere.db', '/server/app.js', '/.env', '/%00']) {
      const x = await fetch(`${s.url}${p}`, { redirect: 'manual' });
      const body = await x.text();
      assert.ok(!body.includes('createApp') && !body.includes('SQLite format'), `${p} leaked a file`);
    }
    const html = await (await fetch(`${s.url}/`)).text();
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'no inline <script>');
    assert.ok(!/\son\w+\s*=|style\s*=/.test(html), 'no inline handlers or style attributes');
    assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(html.replace(/<a [^>]*>/g, '')), 'no third-party resources in the page');
    const m = await (await fetch(`${s.url}/build.json`)).json();
    assert.ok(m.files['/index.html'] && m.combined.length === 64);
  } finally { await s.close(); rmSync(dataDir, { recursive: true, force: true }); }
});

withApp('stored markup is returned as inert JSON text (rendering is textContent-only in the client)', async (t) => {
  const payload = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const w = await t.writeLetter({ title: payload, body: LONG(payload), _salt: 'xss' });
  assert.equal(w.status, 201);
  const r = await t.call('GET', `/api/letters/${w.json.id}`);
  assert.match(r.headers.get('content-type'), /^application\/json/);
  assert.ok(r.json.letter.body.includes('<script>'), 'stored verbatim; escaping is the renderer’s job (tested in the browser)');
});

test('client code never uses innerHTML/outerHTML/insertAdjacentHTML/document.write/eval', () => {
  const dir = join(ROOT, 'public/js');
  const files = [];
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : files.push(p); } };
  walk(dir);
  assert.ok(files.length > 3);
  for (const f of files) {
    const src = readFileSync(f, 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const bad of [/\.innerHTML\s*=/, /\.outerHTML\s*=/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/, /new Function\s*\(/, /setTimeout\s*\(\s*['"`]/, /\.srcdoc\s*=/]) {
      assert.ok(!bad.test(src), `${f.replace(ROOT, '')} uses ${bad}`);
    }
    assert.ok(!/localStorage\.setItem\([^)]*(secret|token|recovery|key)/i.test(src), `${f} stores credentials in localStorage`);
    assert.ok(!/\b(fingerprint|canvas\.toDataURL|AudioContext|getClientRects|navigator\.plugins|navigator\.hardwareConcurrency|navigator\.deviceMemory)\b/.test(src), `${f} touches fingerprinting APIs`);
    assert.ok(!/(googletagmanager|google-analytics|facebook|hotjar|segment\.|mixpanel|plausible|fonts\.googleapis)/i.test(src), `${f} references a third-party service`);
  }
});

test('no secrets or keys are committed to the repository', () => {
  const skip = new Set(['node_modules', 'data', '.git', 'screenshots']);
  const hits = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      if (skip.has(n) || n.startsWith('data-test')) continue;
      const p = join(d, n);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (/\.(woff2?|png|jpg|ico|db)$/.test(n) || n === 'privacy.test.js' || n === 'helpers.js') continue;
      const txt = readFileSync(p, 'utf8');
      if (/BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/.test(txt)) hits.push(`${p}: private key`);
      if (/(SERVER_SECRET|ADMIN_SECRET_SHA256|ADMIN_TOTP_SECRET)\s*[=:]\s*['"]?[0-9A-Za-z]{32,}/.test(txt)) hits.push(`${p}: hard-coded secret`);
    }
  };
  walk(ROOT);
  assert.deepEqual(hits, []);
  assert.ok(!existsSync(join(ROOT, '.env')));
});

// Regression found in the browser E2E run: deleted text lingered in old write-ahead-log frames
// until the next automatic checkpoint. Deleting must scrub the log too, without the test helping.
withApp('24. deleting a letter leaves no text on disk, even without an explicit checkpoint', async (t) => {
  const canary = 'WAL-CANARY-5521 ' + 'this text must not survive its own deletion, nor its removal by a moderator. ';
  const mk = async () => t.writeLetter({ title: 'Canary', body: canary + randomBytes(6).toString('hex') + ' filler filler filler filler' });
  const rawDisk = () => Buffer.concat(readdirSync(t.dir).map((f) => readFileSync(join(t.dir, f))));
  const a = await mk();
  assert.equal(a.status, 201);
  assert.ok(has(rawDisk(), 'WAL-CANARY-5521'), 'sanity: the text is on disk while published');
  const del = await t.call('DELETE', `/api/letters/${a.json.id}`, { headers: { 'x-author-token': a.authorToken } });
  assert.equal(del.status, 200);
  assert.ok(!has(rawDisk(), 'WAL-CANARY-5521'), 'author deletion must erase the text from the data files and the log');
  const b = await mk();
  const { headers } = await t.adminLogin();
  const rm = await t.call('POST', `/admin/api/queue/letter/${b.json.id}/remove`, { headers });
  assert.equal(rm.status, 200);
  assert.ok(!has(rawDisk(), 'WAL-CANARY-5521'), 'moderator removal must erase the text from the data files and the log');
}, { file: true });
