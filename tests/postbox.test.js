// Tests for the second round of return features: Postbox counts, mood picks, prompts, reminder files,
// future-self notes and the aggregate health numbers. Each privacy claim is checked, not assumed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { makeApp, randomToken } from './helpers.js';
import { PROMPTS, promptForDay, indexForDay, archive, anotherPrompt } from '../public/js/prompts.js';
import { reminderIcs, capsuleIcs } from '../public/js/ics.js';

const withApp = (name, fn, opts) => test(name, async () => {
  const t = await makeApp(opts);
  try { await fn(t); } finally { await t.close(); }
});
const hdr = (tok) => ({ 'x-author-token': tok });

withApp('status gives the writer counts of responses and echoes, and nothing about who', async (t) => {
  const w = await t.writeLetter({});
  const id = w.json.id;
  const tok = randomToken();
  const r = await t.call('POST', `/api/letters/${id}/responses`, { body: { kind: 'text', body: 'I know exactly what you mean.', authorToken: tok, pow: await t.pow() } });
  assert.equal(r.status, 201);
  const e = await t.writeLetter({ echoOf: id, title: 'Inspired by it' });
  assert.equal(e.status, 201);
  const st = await t.call('GET', `/api/letters/${id}/status`, { headers: hdr(w.authorToken) });
  assert.equal(st.status, 200);
  assert.equal(st.json.responses, 1);
  assert.equal(st.json.echoes, 1);
  assert.deepEqual(Object.keys(st.json).sort(), ['echoes', 'releaseDay', 'reads', 'responses', 'status'].sort());
  // Someone else's token sees nothing, and no token is refused.
  assert.equal((await t.call('GET', `/api/letters/${id}/status`, { headers: hdr(randomToken()) })).status, 404);
  assert.equal((await t.call('GET', `/api/letters/${id}/status`)).status, 401);
  // The echo count on the letter itself is for the writer only.
  const pub = await t.call('GET', `/api/letters/${id}`);
  assert.equal('echoes' in pub.json.letter, false);
  const mine = await t.call('GET', `/api/letters/${id}`, { headers: hdr(w.authorToken) });
  assert.equal(mine.json.letter.echoes, 1);
});

withApp('random can be asked for one category, and only a plain slug is accepted', async (t) => {
  await t.writeLetter({ category: 'hope', title: 'Hope one' });
  await t.writeLetter({ category: 'anger', title: 'Anger one' });
  for (let i = 0; i < 8; i++) {
    const r = await t.call('GET', '/api/letters/random?cat=hope', { ip: `198.51.100.${i + 1}` });
    assert.equal(r.status, 200);
    const l = await t.call('GET', `/api/letters/${r.json.id}`);
    assert.equal(l.json.letter.category, 'hope');
  }
  const none = await t.call('GET', '/api/letters/random?cat=heartbreak');
  assert.equal(none.json.id, null);
  // An injection attempt is ignored, not executed: it simply does not narrow the pick.
  const odd = await t.call('GET', `/api/letters/random?cat=${encodeURIComponent("x' OR 1=1 --")}`);
  assert.equal(odd.status, 200);
  assert.ok(odd.json.id);
});

withApp('the admin overview adds totals only, nothing tied to a visitor', async (t) => {
  const old = await t.writeLetter({ title: 'An older one' });
  t.clock.advanceDays(9);
  await t.writeLetter({ title: 'A newer one' });
  await t.call('POST', `/api/letters/${old.json.id}/responses`, { body: { kind: 'text', body: 'I know exactly what you mean.', authorToken: randomToken(), pow: await t.pow() } });
  const { headers } = await t.adminLogin();
  const o = await t.call('GET', '/admin/api/overview', { headers });
  assert.equal(o.status, 200);
  const eg = o.json.engagement;
  assert.deepEqual(Object.keys(eg).sort(), ['echoShare', 'lettersAtLeastAWeekOld', 'reachedShare', 'reachedWithinAWeek', 'sealedCapsules']);
  for (const v of Object.values(eg)) assert.ok(v === null || typeof v === 'number');
  assert.equal(eg.lettersAtLeastAWeekOld, 1);
  assert.equal(eg.reachedWithinAWeek, 1);
  assert.equal(eg.reachedShare, 100);
  const raw = JSON.stringify(o.json);
  assert.ok(!/author|token|hash|visitor|session|retention/i.test(Object.keys(eg).join(' ')), 'no per-person field names');
  assert.ok(!raw.includes(old.authorToken));
});

test('prompts: stable for a day, varied across days, never random per visit', () => {
  assert.ok(PROMPTS.length >= 30);
  assert.equal(new Set(PROMPTS).size, PROMPTS.length, 'no duplicate prompts');
  assert.equal(promptForDay('2026-12-14'), promptForDay('2026-12-14'));
  const days = Array.from({ length: PROMPTS.length }, (_, i) => new Date(Date.UTC(2026, 11, 1) + i * 86400_000).toISOString().slice(0, 10));
  assert.equal(new Set(days.map(indexForDay)).size, PROMPTS.length, 'every prompt appears once before any repeats');
  const a = archive('2026-12-14', 5);
  assert.equal(a.length, 5);
  assert.equal(a[0].text, promptForDay('2026-12-14'));
  assert.equal(a[1].day, '2026-12-13');
  for (let i = 0; i < 20; i++) assert.notEqual(anotherPrompt(3).index, 3);
  for (const p of PROMPTS) assert.ok(!/[–—]/.test(p), 'no dashes in prompts');
});

test('reminder file: recurring, ends by itself, carries no letter or personal data', () => {
  for (const every of ['week', 'month']) {
    const ics = reminderIcs({ every, start: '2026-12-21', origin: 'https://example.org', uid: 'abc', now: new Date(Date.UTC(2026, 11, 14)) });
    assert.match(ics, /BEGIN:VCALENDAR[\s\S]*END:VCALENDAR/);
    assert.match(ics, every === 'week' ? /RRULE:FREQ=WEEKLY;COUNT=26/ : /RRULE:FREQ=MONTHLY;COUNT=12/);
    assert.match(ics, /DTSTART;VALUE=DATE:20261221/);
    assert.ok(!/ATTENDEE|ORGANIZER|EMAIL|MAILTO/i.test(ics));
    for (const line of ics.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75, 'folded');
    assert.ok(!/[–—]/.test(ics));
  }
  assert.throws(() => reminderIcs({ every: 'week', start: 'tomorrow', uid: 'a' }), /bad_day/);
  assert.ok(capsuleIcs({ day: '2027-01-01', origin: '', uid: 'x' }).includes('20270101'));
});

test('future-self notes: the lock is honest and lives only in the interface', () => {
  const me = readFileSync(join(import.meta.dirname, '../public/js/pages/me.js'), 'utf8');
  const write = readFileSync(join(import.meta.dirname, '../public/js/pages/write.js'), 'utf8');
  assert.match(me, /not a safe/, 'the desk says the lock is only a nudge');
  assert.match(write, /not a safe/, 'the dialog says the lock is only a nudge');
  assert.match(write, /openOn: day/);
  // A locked note never renders its text before the date.
  assert.match(me, /locked \? null : paragraphs/);
  // Nothing about future-self notes goes to the server.
  assert.ok(!/api\.(post|put|get)\([^)]*openOn/.test(me + write));
});

test('no new source file adds a tracker, a persistent visitor id or a push channel', () => {
  const roots = ['public/js', 'server'];
  const files = roots.flatMap((r) => readdirSync(join(import.meta.dirname, '..', r), { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.js')).map((d) => join(d.parentPath, d.name)));
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.ok(!/navigator\.serviceWorker|PushManager|Notification\.requestPermission|sendBeacon|gtag\(|fbq\(|fingerprint/i.test(src), `${f} has no tracking or push code`);
  }
});

test('copy has no em or en dashes in the new surfaces', () => {
  for (const f of ['public/js/pages/me.js', 'public/js/pages/write.js', 'public/js/pages/discover.js', 'public/js/pages/landing.js', 'public/js/prompts.js']) {
    const src = readFileSync(join(import.meta.dirname, '..', f), 'utf8');
    assert.ok(!/[–—]/.test(src), `${f} has no dash characters`);
  }
});

test('the postbox waits for the page to attach before painting, so an empty desk still shows its message', () => {
  const me = readFileSync(join(import.meta.dirname, '../public/js/pages/me.js'), 'utf8');
  assert.match(me, /async function fillPostbox\(box, cfg\) \{\n  await new Promise\(\(r\) => setTimeout\(r, 0\)\)/);
});
