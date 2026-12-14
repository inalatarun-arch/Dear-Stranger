// Tests for the retention features: the private read count, private notes and capsule reminders.
// The read count is the only one that touches the server, so most of these are about what it must NOT record.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { makeApp, randomToken } from './helpers.js';
import { randomId } from '../server/util.js';
import { emptyLibrary, put, tombstone, mergeLibraries, live } from '../public/js/library-model.js';
import { capsuleIcs } from '../public/js/ics.js';

const withApp = (name, fn, opts) => test(name, async () => {
  const t = await makeApp(opts);
  try { await fn(t); } finally { await t.close(); }
});
const hdr = (tok) => ({ 'x-author-token': tok });

withApp('read count: only the writer can see it, and it counts a read', async (t) => {
  const w = await t.writeLetter({});
  const id = w.json.id;
  // Nobody sees a number on the public routes.
  const pub = await t.call('GET', `/api/letters/${id}`);
  assert.equal('reads' in pub.json.letter, false);
  assert.ok(!JSON.stringify((await t.call('GET', '/api/letters')).json).includes('"reads"'));
  assert.ok(!JSON.stringify((await t.call('GET', '/api/letters/random')).json).includes('"reads"'));
  // A stranger reads it, from a different address from the writer's.
  for (const ip of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) assert.equal((await t.call('POST', `/api/letters/${id}/read`, { body: {}, ip })).status, 200);
  const st = await t.call('GET', `/api/letters/${id}/status`, { headers: hdr(w.authorToken) });
  assert.equal(st.status, 200);
  assert.equal(st.json.reads, 3);
  assert.equal(st.json.status, 'published');
  assert.equal((await t.call('GET', `/api/letters/${id}`, { headers: hdr(w.authorToken) })).json.letter.reads, 3);
});

withApp('read count: the status route refuses everyone but the writer', async (t) => {
  const w = await t.writeLetter({});
  const other = await t.writeLetter({});
  assert.equal((await t.call('GET', `/api/letters/${w.json.id}/status`)).status, 401);
  assert.equal((await t.call('GET', `/api/letters/${w.json.id}/status`, { headers: hdr(randomToken()) })).status, 404);
  // Another writer's token doesn't open this letter either.
  assert.equal((await t.call('GET', `/api/letters/${w.json.id}/status`, { headers: hdr(other.authorToken) })).status, 404);
});

withApp('read count: held, sealed and removed letters are not counted, and the reply never says whether anything was', async (t) => {
  const sealed = await t.writeLetter({ releaseDay: '2027-01-20' });
  assert.equal(sealed.json.status, 'sealed');
  const a = await t.call('POST', `/api/letters/${sealed.json.id}/read`, { body: {} });
  const b = await t.call('POST', `/api/letters/${randomId(8)}/read`, { body: {} });
  const live = await t.writeLetter({});
  const c = await t.call('POST', `/api/letters/${live.json.id}/read`, { body: {} });
  assert.equal(a.status, 200); assert.equal(c.status, 200);
  assert.deepEqual(a.json, c.json);            // same reply whether counted or not: it can't be used to probe
  assert.equal(b.status, 200);                 // an unknown id looks the same too
  const st = await t.call('GET', `/api/letters/${sealed.json.id}/status`, { headers: hdr(sealed.authorToken) });
  assert.equal(st.json.reads, 0);
  assert.equal(st.json.status, 'sealed');
});

withApp('read count: a capsule opens on its day and the writer sees it through the status route', async (t) => {
  const w = await t.writeLetter({ releaseDay: '2026-12-16' });
  assert.equal(w.json.status, 'sealed');
  t.clock.advanceDays(3);
  const st = await t.call('GET', `/api/letters/${w.json.id}/status`, { headers: hdr(w.authorToken) });
  assert.equal(st.json.status, 'published');
});

withApp('read count: floods from one place are capped, and only a counter changes', async (t) => {
  const w = await t.writeLetter({});
  let limited = 0;
  for (let i = 0; i < 260; i++) if ((await t.call('POST', `/api/letters/${w.json.id}/read`, { body: {}, ip: '198.51.100.9' })).status === 429) limited++;
  assert.ok(limited >= 15, 'a flood from one address should be rate limited');
  const st = await t.call('GET', `/api/letters/${w.json.id}/status`, { headers: hdr(w.authorToken) });
  assert.equal(st.json.reads, 240);
});

test('read count: leaves nothing about the reader on disk, and disappears with the letter', async () => {
  const t = await makeApp({ file: true });
  try {
    const IP = '198.51.100.77';
    const a = await t.writeLetter({}); const b = await t.writeLetter({});
    for (const l of [a, b]) await t.call('POST', `/api/letters/${l.json.id}/read`, { body: {}, ip: IP });
    // The rate limiter must not learn which letter was read: its action name is the same for every letter.
    const rl = await t.db.all('SELECT * FROM ratelimit');
    const mentions = JSON.stringify(rl);
    assert.ok(!mentions.includes(a.json.id) && !mentions.includes(b.json.id), 'ratelimit rows must not contain letter ids');
    // One row per letter, a count, nothing else.
    assert.deepEqual((await t.db.all('SELECT * FROM letter_reads ORDER BY letter_id')).map((r) => Object.keys(r).sort().join()), ['letter_id,n', 'letter_id,n']);
    t.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const bytes = Buffer.concat(readdirSync(t.dir).map((f) => readFileSync(join(t.dir, f))));
    assert.ok(!bytes.includes(Buffer.from(IP)));
    // Deleting a letter removes its counter.
    assert.equal((await t.call('DELETE', `/api/letters/${a.json.id}`, { headers: hdr(a.authorToken) })).status, 200);
    assert.equal(await t.db.first('SELECT 1 x FROM letter_reads WHERE letter_id=?', a.json.id), null);
    assert.ok(await t.db.first('SELECT 1 x FROM letter_reads WHERE letter_id=?', b.json.id));
  } finally { await t.close(); }
});

test('the admin module has no way to read the read counter', () => {
  const src = readFileSync(new URL('../server/admin.js', import.meta.url), 'utf8');
  assert.ok(!/letter_reads/.test(src));
});

test('private notes: sync like everything else and a deletion on one device wins over an old copy', () => {
  const a = emptyLibrary(); const b = emptyLibrary();
  put(a, 'notes', 'n1', { title: 'T', body: 'secret words', day: '2026-12-14' }, 100);
  put(a, 'notes', 'n2', { title: 'Keep', body: 'x', day: '2026-12-14' }, 100);
  const merged = mergeLibraries(b, a);
  assert.equal(live(merged.notes).length, 2);
  tombstone(b, 'notes', 'n1', 200);
  const again = mergeLibraries(a, b);
  assert.deepEqual(live(again.notes).map((n) => n.id), ['n2']);
  // A library saved before notes existed still merges.
  const old = { v: 1, written: {}, saved: {}, responses: {}, drafts: {} };
  assert.deepEqual(Object.keys(mergeLibraries(emptyLibrary(), old).notes), []);
});

test('capsule reminder: a plain .ics with the date and nothing about the letter', () => {
  const ics = capsuleIcs({ day: '2027-03-09', origin: 'https://example.org', uid: 'abc123', now: new Date('2026-12-14T12:00:00Z') });
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /DTSTART;VALUE=DATE:20270309\r\n/);
  assert.match(ics, /DTEND;VALUE=DATE:20270310\r\n/);
  assert.match(ics, /DTSTAMP:20261214T120000Z\r\n/);
  assert.match(ics, /URL:https:\/\/example\.org\/me\?tab=written\r\n/);
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  // No line is longer than 75 octets, and no title, id or letter text can appear: the function is never given them.
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
  assert.throws(() => capsuleIcs({ day: 'tomorrow', origin: '', uid: 'x' }));
});
