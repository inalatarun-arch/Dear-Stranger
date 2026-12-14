// Tests for the Tier 2 and 3 additions: the lighter shelf, the hand-picked letter of the day,
// the smaller set of categories and shelves, and the house rule that site copy has no dashes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeApp, LONG } from './helpers.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const withApp = (name, fn, opts) => test(name, async () => {
  const t = await makeApp(opts);
  try { await fn(t); } finally { await t.close(); }
});
let ipn = 0;
const ip = () => `10.9.${Math.floor(ipn / 250)}.${(ipn++ % 250) + 1}`;

withApp('categories are trimmed to nine and shelves to three', async (t) => {
  const cfg = (await t.call('GET', '/api/config')).json;
  assert.deepEqual(cfg.categories.map((c) => c.slug).sort(), ['anger', 'family', 'gratitude', 'heartbreak', 'hope', 'loneliness', 'love', 'other', 'unsent']);
  assert.equal(cfg.collections.length, 3);
});

withApp('lighter shelf: only gratitude, hope and love, never a care letter, in list, search and random', async (t) => {
  const made = {};
  for (const cat of ['gratitude', 'hope', 'love', 'unsent', 'anger', 'loneliness']) made[cat] = (await t.writeLetter({ category: cat, _salt: `m-${cat}`, title: `Lantern ${cat}` }, ip())).json.id;
  const care = await t.writeLetter({ category: 'hope', _salt: 'm-care', title: 'Lantern care', body: LONG('care') + ' Some days I want to die and I never say it.' }, ip());
  assert.equal(care.json.care, true);
  const light = new Set([made.gratitude, made.hope, made.love]);

  const list = (await t.call('GET', '/api/letters?mood=light&limit=24')).json.items.map((i) => i.id);
  assert.equal(list.length, 3);
  for (const id of list) assert.ok(light.has(id), 'only light categories are listed');
  assert.ok(!list.includes(care.json.id), 'a care letter never appears on the lighter shelf');

  const found = (await t.call('GET', '/api/letters?mood=light&q=Lantern&limit=24')).json.items.map((i) => i.id);
  assert.equal(found.length, 3, 'search respects the mood');
  for (const id of found) assert.ok(light.has(id));

  for (let i = 0; i < 40; i++) {
    const id = (await t.call('GET', '/api/letters/random?mood=light')).json.id;
    assert.ok(light.has(id), 'random from the lighter shelf stays on it');
  }
  const unknown = (await t.call('GET', '/api/letters?mood=%27%20OR%201%3D1--&limit=24')).json.items;
  assert.equal(unknown.length, 7, 'an unknown mood is ignored, and cannot inject SQL');
});

withApp('lighter shelf on an empty shelf returns no letter', async (t) => {
  await t.writeLetter({ category: 'unsent', _salt: 'only-unsent' }, ip());
  assert.equal((await t.call('GET', '/api/letters/random?mood=light')).json.id, null);
});

withApp('hand-picked letter of the day: preferred, falls back, cannot pick ineligible letters', async (t) => {
  const a = await t.writeLetter({ _salt: 'pick-a' }, ip());
  const b = await t.writeLetter({ _salt: 'pick-b' }, ip());
  const care = await t.writeLetter({ _salt: 'pick-care', body: LONG('pc') + ' Some days I want to die and I never say it.' }, ip());
  const optout = await t.writeLetter({ _salt: 'pick-out', allowFeature: false }, ip());
  const { headers } = await t.adminLogin();

  assert.equal((await t.call('POST', `/admin/api/curated/${b.json.id}`, { body: { pinned: true } })).status, 403, 'needs an admin session');
  assert.equal((await t.call('POST', `/admin/api/curated/${care.json.id}`, { body: { pinned: true }, headers })).status, 404, 'a care letter cannot be picked');
  assert.equal((await t.call('POST', `/admin/api/curated/${optout.json.id}`, { body: { pinned: true }, headers })).status, 404, 'an opted-out letter cannot be picked');

  const list = (await t.call('GET', '/admin/api/curated', { headers })).json.items;
  const ids = list.map((i) => i.id);
  assert.ok(ids.includes(a.json.id) && ids.includes(b.json.id));
  assert.ok(!ids.includes(care.json.id) && !ids.includes(optout.json.id));
  for (const it of list) assert.deepEqual(Object.keys(it).sort(), ['category', 'day', 'id', 'pinned', 'title'], 'the picker shows titles only');

  assert.equal((await t.call('POST', `/admin/api/curated/${b.json.id}`, { body: { pinned: true }, headers })).status, 200);
  assert.equal((await t.call('GET', '/api/letters/today')).json.letter.id, b.json.id, 'the picked letter is the letter of the day');

  const audit = (await t.call('GET', '/admin/api/audit', { headers })).json.entries.map((e) => e.action);
  assert.ok(audit.includes('curated:add'));
  await t.call('POST', `/admin/api/curated/${b.json.id}`, { body: { pinned: false }, headers });
  t.clock.advanceDays(1);
  const next = (await t.call('GET', '/api/letters/today')).json.letter;
  assert.ok(next, 'with nothing left in the pool, any eligible letter is used');
});

withApp('picked letters leave the pool when the letter is deleted', async (t) => {
  const a = await t.writeLetter({ _salt: 'del-pick' }, ip());
  const { headers } = await t.adminLogin();
  await t.call('POST', `/admin/api/curated/${a.json.id}`, { body: { pinned: true }, headers });
  assert.equal((await t.db.first('SELECT COUNT(*) n FROM curated')).n, 1);
  const del = await t.call('DELETE', `/api/letters/${a.json.id}`, { headers: { 'x-author-token': a.authorToken } });
  assert.equal(del.status, 200);
  assert.equal((await t.db.first('SELECT COUNT(*) n FROM curated')).n, 0);
});

// ── copy rules ──
const walk = (d, out = []) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p, out) : out.push(p); } return out; };
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`])\/\/ .*$/gm, '$1');

test('site copy has no em dashes or en dashes anywhere a visitor can read it', () => {
  const files = [...walk(join(ROOT, 'public')).filter((f) => /\.(js|html|css|svg)$/.test(f)), join(ROOT, 'server/schema.js'), join(ROOT, 'server/moderation.js'), join(ROOT, 'server/admin.js'), join(ROOT, 'server/app.js'), join(ROOT, 'server/seed-data.js')];
  for (const f of files) {
    const src = strip(readFileSync(f, 'utf8'));
    const m = /[—–]/.exec(src);
    assert.ok(!m, `${f.replace(ROOT, '')} has a dash character near: ${m && src.slice(Math.max(0, m.index - 30), m.index + 30)}`);
  }
});

test('the old name is gone from everything a visitor can see', () => {
  const internal = /elsewhere\/(author|library|admin|v1)|x-elsewhere-admin|'elsewhere'|elsewhere-\)|ds-reading/g;
  for (const f of walk(join(ROOT, 'public')).filter((x) => /\.(js|html|svg)$/.test(x))) {
    const src = strip(readFileSync(f, 'utf8')).replace(internal, '');
    assert.ok(!/Elsewhere/.test(src), `${f.replace(ROOT, '')} still says Elsewhere`);
  }
});

test('reading settings store three display choices and nothing else', () => {
  const src = readFileSync(join(ROOT, 'public/js/prefs.js'), 'utf8');
  assert.match(src, /const DEFAULTS = \{ theme: 'system', text: 'normal', motion: 'full' \}/);
  assert.equal((src.match(/localStorage\./g) || []).length, 2, 'one read and one write');
});

test('the motion layer animates only transform and opacity', () => {
  const src = readFileSync(join(ROOT, 'public/js/motion.js'), 'utf8');
  assert.ok(!/window\.addEventListener\(\s*['"]scroll/.test(src) && !/addEventListener\(\s*['"]scroll/.test(src), 'no scroll listeners');
  assert.ok(/prefers-reduced-motion/.test(src));
  for (const prop of ['top', 'left', 'width', 'height', 'margin']) assert.ok(!new RegExp(`\\b${prop}:\\s*\\[`).test(src), `${prop} is not animated`);
});
