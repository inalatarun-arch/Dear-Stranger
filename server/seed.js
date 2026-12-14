// Inserts clearly-labelled FICTIONAL example content (demo=1). Safe to run repeatedly:
// it does nothing if any letters already exist. Remove it all from the admin console
// ("Remove example content") or with `npm run purge -- --examples`.

import { LETTERS, RESPONSES } from './seed-data.js';
import { randomId, sha256Hex, dayOf } from './util.js';

export async function seedExamples(db, { now = Date.now() } = {}) {
  const existing = await db.first('SELECT COUNT(*) n FROM letters');
  if (existing.n > 0) return { seeded: false, reason: 'database already has letters' };
  const ids = new Map();
  const roots = new Map();
  const ordered = [...LETTERS].sort((a, b) => b.ago - a.ago);
  let order = Number((await db.first("SELECT v FROM meta WHERE k='order'")).v);
  for (const l of ordered) {
    const id = randomId(8);
    ids.set(l.key, id);
    const parent = l.echo ? ids.get(l.echo) : null;
    const root = parent ? roots.get(l.echo) || ids.get(l.echo) : null;
    roots.set(l.key, root);
    const sealed = !!l.sealUntil;
    if (!sealed) order += 1;
    await db.run(
      `INSERT INTO letters(id,title,body,category,status,responses_enabled,allow_feature,care,echo_of,echo_root,author_hash,content_hash,published_day,release_day,pub_order,demo)
       VALUES(?,?,?,?,?,1,1,?,?,?,?,?,?,?,?,1)`,
      id, l.title, l.body, l.category, sealed ? 'sealed' : 'published', l.care ? 1 : 0, parent, root,
      await sha256Hex(`seed-author:${randomId(16)}`), await sha256Hex(`${l.title}\n${l.body}`.toLowerCase().replace(/\s+/g, ' ')),
      dayOf(now - l.ago * 86400_000), l.sealUntil ?? null, sealed ? null : order);
  }
  await db.run("UPDATE meta SET v=? WHERE k='order'", String(order));
  let nResp = 0;
  for (const [key, kind, body] of RESPONSES) {
    const letter = LETTERS.find((l) => l.key === key);
    await db.run(
      `INSERT INTO responses(id,letter_id,kind,body,status,author_hash,content_hash,published_day,demo) VALUES(?,?,?,?, 'published', ?,?,?,1)`,
      randomId(8), ids.get(key), kind, body, await sha256Hex(`seed-author:${randomId(16)}`), await sha256Hex(`seed-resp:${randomId(12)}`),
      dayOf(now - Math.max(0, letter.ago - 1) * 86400_000));
    nResp++;
  }
  return { seeded: true, letters: LETTERS.length, responses: nResp };
}
