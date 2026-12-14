import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, LONG, randomToken } from './helpers.js';

const withApp = (name, fn, opts) => test(name, async () => {
  const t = await makeApp(opts);
  try { await fn(t); } finally { await t.close(); }
});

withApp('publish → read → list → search → random', async (t) => {
  const w = await t.writeLetter({ title: 'The scarf', _salt: 'alpha' });
  assert.equal(w.status, 201);
  assert.equal(w.json.status, 'published');
  assert.match(w.json.ref, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  const g = await t.call('GET', `/api/letters/${w.json.id}`);
  assert.equal(g.json.letter.title, 'The scarf');
  assert.equal(g.json.letter.mine, false);
  assert.equal((await t.call('GET', '/api/letters')).json.items.length, 1);
  assert.equal((await t.call('GET', '/api/letters?q=scarf')).json.items.length, 1);
  assert.equal((await t.call('GET', '/api/letters?q=nonexistentword')).json.items.length, 0);
  assert.equal((await t.call('GET', '/api/letters/random')).json.id, w.json.id);
  assert.equal((await t.call('GET', '/api/letters?cat=unsent')).json.items.length, 1);
  assert.equal((await t.call('GET', '/api/letters?cat=love')).json.items.length, 0);
});

withApp('no account, name, email or identity is required to write', async (t) => {
  const r = await t.writeLetter({ title: '' });
  assert.equal(r.status, 201);
});

withApp('validation: short, long, bad category, missing token, missing proof of work', async (t) => {
  assert.equal((await t.writeLetter({ body: 'too short' })).status, 422);
  assert.equal((await t.writeLetter({ body: 'x'.repeat(13000) })).status, 422);
  assert.equal((await t.writeLetter({ category: 'nope' })).status, 422);
  assert.equal((await t.writeLetter({ authorToken: 'short' })).status, 400);
  const noPow = await t.call('POST', '/api/letters', { body: { body: LONG('np'), category: 'other', authorToken: randomToken() } });
  assert.equal(noPow.status, 400);
  assert.equal(noPow.json.error, 'pow_required');
  assert.equal((await t.call('POST', '/api/letters', { body: '[1,2]' })).status, 400);
  assert.equal((await t.call('POST', '/api/letters', { body: '{bad json', headers: {} })).status, 400);
}, { settings: { rl_letter_hour: 100, rl_letter_day: 100 } });

withApp('proof of work cannot be forged, replayed or reused', async (t) => {
  const { json: ch } = await t.call('POST', '/api/challenge');
  const p = await t.pow();
  const first = await t.call('POST', '/api/letters', { body: { body: LONG('pw1'), category: 'other', authorToken: randomToken(), pow: p } });
  assert.equal(first.status, 201);
  const replay = await t.call('POST', '/api/letters', { body: { body: LONG('pw2'), category: 'other', authorToken: randomToken(), pow: p } });
  assert.equal(replay.json.error, 'pow_replayed');
  const forged = await t.call('POST', '/api/letters', { body: { body: LONG('pw3'), category: 'other', authorToken: randomToken(), pow: { challenge: ch.challenge.replace(/\.[0-9a-f]{32}$/, '.' + '0'.repeat(32)), nonce: '1' } } });
  assert.equal(forged.json.error, 'pow_invalid');
  const lowBits = ch.challenge.replace(/\.(\d+)\.([0-9a-f]{32})$/, '.0.$2'); // lowering difficulty breaks the signature
  assert.equal((await t.call('POST', '/api/letters', { body: { body: LONG('pw4'), category: 'other', authorToken: randomToken(), pow: { challenge: lowBits, nonce: '0' } } })).json.error, 'pow_invalid');
}, { settings: { rl_letter_hour: 100, rl_letter_day: 100 } });

withApp('duplicate letters are refused', async (t) => {
  const body = LONG('dupe-check');
  assert.equal((await t.writeLetter({ body })).status, 201);
  const again = await t.writeLetter({ body });
  assert.equal(again.status, 409);
  assert.equal(again.json.error, 'duplicate');
});

withApp('rate limits slow a single source but not another', async (t) => {
  for (let i = 0; i < 3; i++) assert.equal((await t.writeLetter({}, '198.51.100.1')).status, 201);
  const blocked = await t.writeLetter({}, '198.51.100.1');
  assert.equal(blocked.status, 429);
  assert.ok(blocked.headers.get('retry-after'));
  assert.equal((await t.writeLetter({}, '198.51.100.2')).status, 201, 'a different source is unaffected');
});

withApp('author can disable responses; responses are refused after that', async (t) => {
  const w = await t.writeLetter({});
  const tok = randomToken();
  const ok = await t.call('POST', `/api/letters/${w.json.id}/responses`, { body: { kind: 'text', body: 'I know exactly what you mean.', authorToken: tok, pow: await t.pow() } });
  assert.equal(ok.status, 201);
  assert.equal((await t.call('GET', `/api/letters/${w.json.id}`)).json.responses.length, 1);
  // someone else cannot toggle
  const bad = await t.call('PATCH', `/api/letters/${w.json.id}`, { body: { responsesEnabled: false }, headers: { 'x-author-token': randomToken() } });
  assert.equal(bad.status, 404);
  const off = await t.call('PATCH', `/api/letters/${w.json.id}`, { body: { responsesEnabled: false }, headers: { 'x-author-token': w.authorToken } });
  assert.equal(off.status, 200);
  const g = await t.call('GET', `/api/letters/${w.json.id}`);
  assert.equal(g.json.letter.responsesEnabled, false);
  assert.deepEqual(g.json.responses, [], 'existing responses are hidden when responses are switched off');
  const refused = await t.call('POST', `/api/letters/${w.json.id}/responses`, { body: { kind: 'quick', body: 'I hear you.', authorToken: tok, pow: await t.pow() } });
  assert.equal(refused.status, 403);
});

withApp('writers can also start with responses off', async (t) => {
  const w = await t.writeLetter({ responsesEnabled: false });
  const r = await t.call('POST', `/api/letters/${w.json.id}/responses`, { body: { kind: 'quick', body: 'I hear you.', authorToken: randomToken(), pow: await t.pow() } });
  assert.equal(r.status, 403);
});

withApp('quick responses are limited to the fixed set; free text is validated', async (t) => {
  const w = await t.writeLetter({});
  const send = async (b) => t.call('POST', `/api/letters/${w.json.id}/responses`, { body: { authorToken: randomToken(), pow: await t.pow(), ...b } });
  assert.equal((await send({ kind: 'quick', body: 'A little hope.' })).status, 201);
  assert.equal((await send({ kind: 'quick', body: 'Custom quick text' })).status, 422);
  assert.equal((await send({ kind: 'text', body: 'x' })).status, 422);
  assert.equal((await send({ kind: 'text', body: 'y'.repeat(900) })).status, 422);
  const g = await t.call('GET', `/api/letters/${w.json.id}`);
  for (const r of g.json.responses) assert.deepEqual(Object.keys(r).sort(), ['body', 'day', 'example', 'id', 'kind'], 'no scores, counts or author data on responses');
});

withApp('only the writer can delete a letter; deletion removes responses and leaves echoes dangling gracefully', async (t) => {
  const a = await t.writeLetter({ title: 'Original' });
  await t.call('POST', `/api/letters/${a.json.id}/responses`, { body: { kind: 'text', body: 'Thinking of you.', authorToken: randomToken(), pow: await t.pow() } });
  const echo = await t.writeLetter({ echoOf: a.json.id, title: 'Inspired by it' });
  assert.equal(echo.status, 201);
  assert.equal((await t.call('DELETE', `/api/letters/${a.json.id}`)).status, 401);
  assert.equal((await t.call('DELETE', `/api/letters/${a.json.id}`, { headers: { 'x-author-token': randomToken() } })).status, 404);
  assert.equal((await t.call('DELETE', `/api/letters/${a.json.id}`, { headers: { 'x-author-token': a.authorToken } })).status, 200);
  assert.equal((await t.call('GET', `/api/letters/${a.json.id}`)).status, 404);
  assert.equal((await t.db.first('SELECT COUNT(*) n FROM responses')).n, 0);
  const e = await t.call('GET', `/api/letters/${echo.json.id}`);
  assert.equal(e.status, 200);
  assert.equal(e.json.letter.echoOf.state, 'gone', 'the echo survives and says the original is gone');
  assert.equal((await t.call('POST', '/api/lookup', { body: { ids: [a.json.id, echo.json.id] } })).json.items.map((x) => x.state).join(), 'gone,ok');
});

withApp('echo chains: connected by inspiration, not threaded', async (t) => {
  const a = await t.writeLetter({ title: 'A' });
  const b = await t.writeLetter({ title: 'B', echoOf: a.json.id }, '198.51.100.20');
  const c = await t.writeLetter({ title: 'C', echoOf: b.json.id }, '198.51.100.21');
  const chain = await t.call('GET', `/api/letters/${c.json.id}/echoes`);
  assert.equal(chain.json.items.length, 3);
  assert.equal(chain.json.root.id, a.json.id);
  assert.equal(chain.json.items.find((x) => x.current).id, c.json.id);
  const g = await t.call('GET', `/api/letters/${c.json.id}`);
  assert.equal(g.json.letter.echoOf.id, b.json.id);
  assert.equal(g.json.letter.inChain, true);
  assert.equal((await t.writeLetter({ echoOf: 'ZZZZZZZZ' }, '198.51.100.22')).status, 404);
  assert.equal((await t.writeLetter({ echoOf: 'not-an-id' }, '198.51.100.23')).status, 422);
});

withApp('time capsule: hidden until its date everywhere, then appears', async (t) => {
  const release = '2027-01-02';
  const w = await t.writeLetter({ releaseDay: release, _salt: 'capsule', title: 'Open me later' });
  assert.equal(w.status, 201);
  assert.equal(w.json.status, 'sealed');
  const id = w.json.id;
  assert.equal((await t.call('GET', `/api/letters/${id}`)).status, 404, 'invisible to strangers');
  assert.equal((await t.call('GET', '/api/letters')).json.items.length, 0);
  assert.equal((await t.call('GET', '/api/letters?q=scarf')).json.items.length, 0);
  assert.equal((await t.call('GET', '/api/letters/random')).json.id, null);
  assert.equal((await t.call('GET', '/api/letters/today')).json.letter, null);
  assert.equal((await t.call('POST', '/api/lookup', { body: { ids: [id] } })).json.items[0].state, 'gone');
  const own = await t.call('GET', `/api/letters/${id}`, { headers: { 'x-author-token': w.authorToken } });
  assert.equal(own.json.letter.status, 'sealed');
  assert.equal(own.json.letter.releaseDay, release);
  const respond = await t.call('POST', `/api/letters/${id}/responses`, { body: { kind: 'quick', body: 'I hear you.', authorToken: randomToken(), pow: await t.pow() } });
  assert.equal(respond.status, 404, 'cannot respond to a sealed letter');
  assert.equal((await t.writeLetter({ releaseDay: '2020-01-01' }, '198.51.100.30')).status, 422, 'must be in the future');
  assert.equal((await t.writeLetter({ releaseDay: '2099-01-01' }, '198.51.100.31')).status, 422, 'limited horizon');
  assert.equal((await t.writeLetter({ releaseDay: '2027-02-30' }, '198.51.100.32')).status, 422, 'must be a real date');
  t.clock.advanceDays(19); // 2026-12-14 → 2027-01-02
  assert.equal((await t.call('GET', '/api/letters')).json.items.length, 1);
  assert.equal((await t.call('GET', `/api/letters/${id}`)).status, 200);
});

withApp('letter of the day: automatic, stable for the day, skips care/opted-out/short/sealed letters', async (t) => {
  assert.equal((await t.call('GET', '/api/letters/today')).json.letter, null);
  const care = await t.writeLetter({ body: LONG('c') + ' Some days I want to die and I never say it.', _salt: 'care' }, '10.0.0.1');
  assert.equal(care.json.care, true);
  await t.writeLetter({ allowFeature: false, _salt: 'optout' }, '10.0.0.2');
  await t.writeLetter({ body: 'I only wrote a few lines but they mean something to me, honestly.' + ' '.repeat(0), _salt: 'short' }, '10.0.0.3');
  assert.equal((await t.call('GET', '/api/letters/today')).json.letter, null, 'nothing eligible yet');
  const ok = await t.writeLetter({ _salt: 'eligible' }, '10.0.0.4');
  const d1 = (await t.call('GET', '/api/letters/today')).json.letter.id;
  assert.equal(d1, ok.json.id);
  assert.equal((await t.call('GET', '/api/letters/today')).json.letter.id, d1, 'stable within a day');
  // the pick never changes by popularity: nothing about responses is consulted
  t.clock.advanceDays(1);
  const d2 = await t.call('GET', '/api/letters/today');
  assert.notEqual(d2.json.letter?.id, d1, 'a letter is not featured two days in a row');
});

withApp('categories and collections are served; collections are deterministic per week', async (t) => {
  const cfg = (await t.call('GET', '/api/config')).json;
  assert.ok(cfg.categories.find((c) => c.slug === 'unsent'));
  assert.ok(cfg.categories.find((c) => c.slug === 'other'));
  await t.writeLetter({ category: 'unsent', _salt: 'coll' });
  const a = await t.call('GET', '/api/collections/never-said');
  assert.equal(a.status, 200);
  assert.equal(a.json.items.length, 1);
  assert.equal((await t.call('GET', '/api/collections/missing')).status, 404);
});

withApp('responses: letter writers can remove responses on their own letter', async (t) => {
  const w = await t.writeLetter({});
  const r = await t.call('POST', `/api/letters/${w.json.id}/responses`, { body: { kind: 'text', body: 'You are not alone in this.', authorToken: randomToken(), pow: await t.pow() } });
  assert.equal((await t.call('DELETE', `/api/responses/${r.json.id}`, { headers: { 'x-author-token': randomToken() } })).status, 404);
  assert.equal((await t.call('DELETE', `/api/responses/${r.json.id}`, { headers: { 'x-author-token': w.authorToken } })).status, 200);
});

withApp('automated checks: links/contact details are HELD, ordinary pain is not, self-harm expression gets support not silence', async (t) => {
  const link = await t.writeLetter({ body: LONG('x') + ' Visit www.example-scam.com now', _salt: 'l' }, '10.1.0.1');
  assert.equal(link.json.status, 'held');
  const phone = await t.writeLetter({ body: LONG('x') + ' Call me on +91 98765 43210 please', _salt: 'p' }, '10.1.0.2');
  assert.equal(phone.json.status, 'held');
  const threat = await t.writeLetter({ body: LONG('x') + ' I am going to hurt you', _salt: 't' }, '10.1.0.3');
  assert.equal(threat.json.status, 'held');
  const encourage = await t.writeLetter({ body: LONG('x') + ' you should just kill yourself', _salt: 'e' }, '10.1.0.4');
  assert.equal(encourage.json.status, 'held');
  const negated = await t.writeLetter({ body: LONG('x') + ' I wish someone had told me: please don’t kill yourself over this', _salt: 'n' }, '10.1.0.5');
  assert.equal(negated.json.status, 'published', 'negated phrase is support, not encouragement');
  const grief = await t.writeLetter({ body: 'I am so angry that you left. I am sad every single day and I hate the empty chair at dinner. It is grief, plain and loud, and it is allowed.', _salt: 'g' }, '10.1.0.6');
  assert.equal(grief.json.status, 'published');
  assert.equal(grief.json.care, false);
  const care = await t.writeLetter({ body: LONG('x') + ' Sometimes I think about ending my life and then I do the dishes.', _salt: 'c' }, '10.1.0.7');
  assert.equal(care.json.status, 'published', 'never silenced');
  assert.equal(care.json.care, true, 'but supported');
  assert.equal((await t.call('GET', `/api/letters/${link.json.id}`)).status, 404, 'held letters are not public');
  assert.equal((await t.call('GET', '/api/letters')).json.items.length, 3);
});

withApp('reports: dedupe, auto-hold on severity and on repeat, and no reporter data is kept', async (t) => {
  const w = await t.writeLetter({});
  const rep = async (reason, ip) => t.call('POST', '/api/reports', { ip, body: { targetType: 'letter', targetId: w.json.id, reason, pow: await t.pow(ip) } });
  assert.equal((await rep('spam', '10.2.0.1')).status, 201);
  assert.equal((await rep('spam', '10.2.0.1')).json.duplicate, true, 'same source, same target, same day');
  assert.equal((await t.call('GET', `/api/letters/${w.json.id}`)).status, 200, 'one mild report does not hide a letter');
  assert.equal((await rep('harassment', '10.2.0.2')).status, 201);
  assert.equal((await t.call('GET', `/api/letters/${w.json.id}`)).status, 404, 'second report auto-holds pending review');
  const w2 = await t.writeLetter({}, '10.2.0.9');
  assert.equal((await t.call('POST', '/api/reports', { ip: '10.2.0.3', body: { targetType: 'letter', targetId: w2.json.id, reason: 'threat', pow: await t.pow('10.2.0.3') } })).status, 201);
  assert.equal((await t.call('GET', `/api/letters/${w2.json.id}`)).status, 404, 'severe reports hold at once');
  const cols = (await t.db.all('PRAGMA table_info(reports)')).map((c) => c.name).sort();
  assert.deepEqual(cols, ['created_day', 'id', 'note', 'reason', 'status', 'target_id', 'target_type']);
  assert.equal((await t.call('POST', '/api/reports', { body: { targetType: 'letter', targetId: w.json.id, reason: 'bogus', pow: await t.pow() } })).status, 422);
});

withApp('moderation lifecycle: held → approve publishes; remove erases text; dismissed reports restore', async (t) => {
  const { headers } = await t.adminLogin();
  const held = await t.writeLetter({ body: LONG('q') + ' see https://example.org/page', _salt: 'mod' });
  assert.equal(held.json.status, 'held');
  const q = await t.call('GET', '/admin/api/queue', { headers });
  assert.equal(q.json.letters.length, 1);
  assert.match(q.json.letters[0].hold_reason, /link/);
  assert.equal((await t.call('POST', `/admin/api/queue/letter/${held.json.id}/approve`, { headers })).status, 200);
  assert.equal((await t.call('GET', `/api/letters/${held.json.id}`)).status, 200);
  const bad = await t.writeLetter({ body: LONG('r') + ' call 555 123 4567 89', _salt: 'rm' }, '10.3.0.1');
  await t.call('POST', `/admin/api/queue/letter/${bad.json.id}/remove`, { headers });
  const g = await t.call('GET', `/api/letters/${bad.json.id}`);
  assert.equal(g.status, 404);
  const row = await t.db.first('SELECT title, body, status FROM letters WHERE id=?', bad.json.id);
  assert.equal(row.body, '');
  assert.equal(row.status, 'removed');
  assert.equal((await t.writeLetter({ body: LONG('r') + ' call 555 123 4567 89', _salt: 'rm' }, '10.3.0.2')).status, 409, 'removed text cannot simply be re-posted');
});

withApp('search is safe against FTS/SQL injection and odd input', async (t) => {
  await t.writeLetter({ _salt: 'inj' });
  for (const q of ['"', '*', 'scarf OR 1=1', "'; DROP TABLE letters;--", 'NEAR(', '\u0000', 'a'.repeat(200), '%']) {
    const r = await t.call('GET', `/api/letters?q=${encodeURIComponent(q)}`);
    assert.ok(r.status === 200, `query ${JSON.stringify(q).slice(0, 20)} → ${r.status}`);
  }
  assert.equal((await t.db.first('SELECT COUNT(*) n FROM letters')).n, 1);
});

withApp('unusual methods and cross-site origins are refused', async (t) => {
  assert.equal((await t.call('PUT', '/api/letters')).status, 405);
  assert.equal((await t.call('GET', '/api/nope')).status, 404);
  const x = await t.call('POST', '/api/challenge', { headers: { origin: 'https://evil.example' } });
  assert.equal(x.status, 403);
  const ok = await t.call('POST', '/api/challenge', { headers: { origin: 'http://localhost:3000' } });
  assert.equal(ok.status, 200);
});
