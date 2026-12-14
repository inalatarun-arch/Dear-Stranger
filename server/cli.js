// Operator CLI.  node --no-warnings server/cli.js <command>
//   admin-init   Generate an admin secret (+ optional TOTP secret). Prints values ONCE; stores nothing.
//   seed         Insert clearly-labelled fictional example letters.
//   backup       Consistent snapshot of the database into data/backups/ (keeps the last 14).
//   purge        Housekeeping: expired limiter rows, spent PoW ids, and (--examples) example content.

import { randomBytes, createHash } from 'node:crypto';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { openNodeDb } from './db-node.js';
import { migrate } from './app.js';
import { seedExamples } from './seed.js';
import { dayOf } from './util.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.DATA_DIR || join(ROOT, 'data');
const cmd = process.argv[2];

const b32 = (buf) => {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = ''; let out = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += A[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
};

if (cmd === 'admin-init') {
  const secret = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(`elsewhere/admin/v1:${secret}`).digest('hex');
  const totp = b32(randomBytes(20));
  console.log(`
Admin credentials generated. They are shown ONCE and are not stored anywhere by Dear Stranger.

  Admin secret (keep in your password manager):  ${secret}

Add these to your hosting environment (as secrets, never in the repository):

  ADMIN_SECRET_SHA256=${hash}
  ADMIN_TOTP_SECRET=${totp}      # optional but recommended: add this key to an authenticator app

If you lose the admin secret, run this command again and replace the environment values.
`);
} else if (cmd === 'seed' || cmd === 'backup' || cmd === 'purge') {
  const db = openNodeDb(join(dataDir, 'dear-stranger.db'));
  await migrate(db);
  if (cmd === 'seed') {
    console.log(await seedExamples(db));
  } else if (cmd === 'backup') {
    const dir = join(dataDir, 'backups');
    mkdirSync(dir, { recursive: true });
    const today = dayOf(Date.now());
    const file = join(dir, `dear-stranger-${today}.db`);
    rmSync(file, { force: true });
    db.raw.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    const keep = 14;
    const all = readdirSync(dir).filter((f) => /^dear-stranger-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const old of all.slice(0, Math.max(0, all.length - keep))) rmSync(join(dir, old));
    await db.run("INSERT INTO meta(k,v) VALUES('last_backup_day',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", today);
    console.log(`Backup written: ${file} (${(statSync(file).size / 1024).toFixed(0)} KiB). Keeping the newest ${keep}; older copies are deleted, which is how deleted letters age out of backups.`);
  } else {
    const r1 = await db.run('DELETE FROM ratelimit');
    const r2 = await db.run('DELETE FROM pow_used WHERE exp < ?', Date.now());
    console.log(`Cleared ${r1.changes} limiter rows and ${r2.changes} spent proof-of-work ids.`);
    if (process.argv.includes('--examples')) {
      const ids = (await db.all('SELECT id FROM letters WHERE demo=1')).map((r) => r.id);
      for (const id of ids) await db.run('DELETE FROM responses WHERE letter_id=?', id);
      await db.run('DELETE FROM daily'); await db.run('DELETE FROM letters WHERE demo=1');
      console.log(`Removed ${ids.length} example letters and their responses.`);
    }
  }
  await db.close();
} else {
  console.log('Usage: node --no-warnings server/cli.js <admin-init|seed|backup|purge [--examples]>');
  process.exitCode = 1;
}
