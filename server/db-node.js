// Node adapter exposing a small, D1-shaped async API over node:sqlite.
// The application code only uses first/all/run/exec/batch, so the same code can
// run against Cloudflare D1 (see deploy/cloudflare/d1-adapter.js).

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openNodeDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const raw = new DatabaseSync(path);
  // secure_delete overwrites freed pages, so deleted letters do not linger in the file.
  raw.exec('PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000; PRAGMA synchronous=NORMAL;');
  const cache = new Map();
  const stmt = (sql) => {
    let s = cache.get(sql);
    if (!s) cache.set(sql, (s = raw.prepare(sql)));
    return s;
  };
  const clean = (args) => args.map((a) => (a === undefined ? null : a));
  return {
    kind: 'node:sqlite',
    raw,
    async first(sql, ...a) {
      return stmt(sql).get(...clean(a)) ?? null;
    },
    async all(sql, ...a) {
      return stmt(sql).all(...clean(a));
    },
    async run(sql, ...a) {
      const r = stmt(sql).run(...clean(a));
      return { changes: Number(r.changes) };
    },
    async exec(sql) {
      raw.exec(sql);
    },
    /** list of [sql, ...args] executed atomically */
    async batch(list) {
      raw.exec('BEGIN IMMEDIATE');
      try {
        for (const [sql, ...a] of list) stmt(sql).run(...clean(a));
        raw.exec('COMMIT');
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
    /** Truncate the write-ahead log so text that was just deleted is not left behind in old log frames. */
    async scrub() {
      try { raw.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* best effort */ }
    },
    async close() {
      raw.close();
    },
  };
}
