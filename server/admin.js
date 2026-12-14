// Administrator API.
//
// DESIGN RULE: this module may only read PUBLIC content and aggregate counts.
//  * It never selects author_hash, content_hash, or anything from the `library` table
//    except COUNT(*).
//  * Every SELECT lists its columns explicitly (tests/privacy.test.js greps this file
//    to make sure `SELECT *` and `library` never appear outside the count query).
//  * The moderation queue exposes only content that is held or has open reports.
//  * There is no impersonation, no per-user view and no search across identities,
//    because no such identity exists on the server.

import { HttpError, json, sha256Hex, safeEqual, hmacHex, randomId, dayOf, isRealDay } from './util.js';
import { DEFAULT_SETTINGS } from './schema.js';

const enc = new TextEncoder();

// ---------- TOTP (RFC 6238, HMAC-SHA1, 30s step, 6 digits) ----------
export function base32Decode(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of s.replace(/=+$/, '').replace(/\s+/g, '').toUpperCase()) {
    const v = A.indexOf(ch);
    if (v < 0) throw new Error('bad base32');
    bits += v.toString(2).padStart(5, '0');
  }
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return new Uint8Array(out);
}
export async function hotp(keyBytes, counter) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(counter));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = sig[19] & 15;
  const code = (((sig[o] & 0x7f) << 24) | (sig[o + 1] << 16) | (sig[o + 2] << 8) | sig[o + 3]) % 1_000_000;
  return String(code).padStart(6, '0');
}
export async function verifyTotp(base32Secret, code, nowMs, window = 1) {
  if (!/^\d{6}$/.test(String(code))) return false;
  const key = base32Decode(base32Secret);
  const step = Math.floor(nowMs / 30000);
  let ok = false;
  for (let w = -window; w <= window; w++) ok = safeEqual(await hotp(key, step + w), String(code)) || ok;
  return ok;
}

const SETTING_RULES = {
  pow_bits: [0, 22], min_letter_chars: [10, 500], max_letter_chars: [500, 50000], max_title_chars: [20, 300],
  max_response_chars: [50, 3000], hold_links: [0, 1], auto_hold_reports: [1, 20], max_capsule_years: [1, 20],
  rl_letter_hour: [1, 100], rl_letter_day: [1, 500], rl_response_hour: [1, 300], rl_report_hour: [1, 100],
  rl_library_hour: [10, 2000], rl_library_create_day: [1, 100], rl_challenge_hour: [10, 2000],
  max_libraries: [100, 5_000_000], show_example_labels: [0, 1],
};

export function registerAdmin({ route, db, env, secret, settings, bustSettings, limit, hit, need, readBody, nextOrder, now }) {
  const ADMIN_SALT = 'elsewhere/admin/v1:';
  const configured = () => typeof env.ADMIN_SECRET_SHA256 === 'string' && /^[0-9a-f]{64}$/i.test(env.ADMIN_SECRET_SHA256);

  async function sessionToken(ts) {
    const epoch = (await db.first("SELECT v FROM meta WHERE k='admin_epoch'"))?.v ?? '0';
    const payload = `${ts + 2 * 3600_000}.${epoch}.${randomId(10)}`;
    const sig = (await hmacHex(secret, `admin-session:${payload}`)).slice(0, 40);
    return `${payload}.${sig}`;
  }
  async function sessionValid(c) {
    const cookie = c.req.headers.get('cookie') || '';
    const m = /(?:^|;\s*)el_admin=([0-9]+\.[0-9]+\.[A-Z0-9]+\.[0-9a-f]{40})/.exec(cookie);
    if (!m) return false;
    const [exp, epoch, rnd, sig] = m[1].split('.');
    const expect = (await hmacHex(secret, `admin-session:${exp}.${epoch}.${rnd}`)).slice(0, 40);
    if (!safeEqual(sig, expect) || Number(exp) < c.now) return false;
    const cur = (await db.first("SELECT v FROM meta WHERE k='admin_epoch'"))?.v ?? '0';
    return epoch === cur;
  }
  /** Wraps a handler: needs a valid session cookie AND the custom header (CSRF defence in depth). */
  const guarded = (handler) => async (c) => {
    need(configured(), 503, 'admin_disabled', 'The admin console is not configured.');
    need(c.req.headers.get('x-elsewhere-admin') === '1', 403, 'csrf', 'Forbidden.');
    need(await sessionValid(c), 401, 'unauthorised', 'Please sign in.');
    return handler(c);
  };
  const audit = (c, action, target = '', detail = '') =>
    db.run('INSERT INTO admin_audit(day, action, target, detail) VALUES(?,?,?,?)', c.day, action, target, detail);

  route('POST', '/admin/api/login', 'admin-login', async (c) => {
    need(configured(), 503, 'admin_disabled', 'The admin console is not configured.');
    need(c.req.headers.get('x-elsewhere-admin') === '1', 403, 'csrf', 'Forbidden.');
    await limit(c, 'admin-login', 8, 900, 'Too many attempts. Wait fifteen minutes.');
    const g = await db.first("SELECT COUNT(*) n FROM ratelimit WHERE bucket='admin-global' AND win=?", Math.floor(c.now / 3600_000));
    need(!g || g.n < 40, 429, 'slow_down', 'Too many attempts. Wait a while.');
    await db.run("INSERT INTO ratelimit(bucket,win,n) VALUES('admin-global',?,1) ON CONFLICT(bucket,win) DO UPDATE SET n=n+1", Math.floor(c.now / 3600_000));
    const b = await readBody(c, 2048);
    const secretOk = safeEqual(await sha256Hex(ADMIN_SALT + String(b.secret ?? '')), env.ADMIN_SECRET_SHA256.toLowerCase());
    const totpOk = env.ADMIN_TOTP_SECRET ? await verifyTotp(env.ADMIN_TOTP_SECRET, b.code, c.now) : true;
    if (!(secretOk && totpOk)) throw new HttpError(401, 'bad_credentials', 'That didn’t work.');
    const secure = env.SECURE_COOKIES === '1' || env.NODE_ENV === 'production' || c.url.protocol === 'https:';
    await audit(c, 'login');
    return json({ ok: true }, 200, {
      'set-cookie': `el_admin=${await sessionToken(c.now)}; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=7200${secure ? '; Secure' : ''}`,
    });
  });

  route('POST', '/admin/api/logout', 'admin-session', guarded(async (c) => {
    await db.run("INSERT INTO meta(k,v) VALUES('admin_epoch','1') ON CONFLICT(k) DO UPDATE SET v=CAST(v AS INTEGER)+1");
    await audit(c, 'logout');
    return json({ ok: true }, 200, { 'set-cookie': 'el_admin=; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=0' });
  }));

  route('GET', '/admin/api/session', 'admin-session', guarded(async () => json({ ok: true, totp: !!env.ADMIN_TOTP_SECRET })));

  // ---------- aggregate overview: counts only ----------
  route('GET', '/admin/api/overview', 'admin-session', guarded(async (c) => {
    const one = async (sql, ...a) => Number((await db.first(sql, ...a)).n);
    const byCat = await db.all("SELECT category, COUNT(*) n FROM letters WHERE status='published' GROUP BY category ORDER BY n DESC");
    const perDay = await db.all("SELECT published_day day, COUNT(*) n FROM letters WHERE status='published' AND demo=0 AND published_day >= ? GROUP BY published_day ORDER BY day", dayOf(c.now - 13 * 86400_000));
    return json({
      letters: {
        published: await one("SELECT COUNT(*) n FROM letters WHERE status='published'"),
        held: await one("SELECT COUNT(*) n FROM letters WHERE status='held'"),
        sealed: await one("SELECT COUNT(*) n FROM letters WHERE status='sealed'"),
        removed: await one("SELECT COUNT(*) n FROM letters WHERE status='removed'"),
        examples: await one('SELECT COUNT(*) n FROM letters WHERE demo=1'),
        echoes: await one("SELECT COUNT(*) n FROM letters WHERE echo_of IS NOT NULL AND status='published'"),
      },
      responses: {
        published: await one("SELECT COUNT(*) n FROM responses WHERE status='published'"),
        held: await one("SELECT COUNT(*) n FROM responses WHERE status='held'"),
      },
      reports: { open: await one("SELECT COUNT(*) n FROM reports WHERE status='open'") },
      queue: {
        letters: await one("SELECT COUNT(*) n FROM letters WHERE status='held'") + await one("SELECT COUNT(DISTINCT target_id) n FROM reports WHERE status='open' AND target_type='letter'"),
        responses: await one("SELECT COUNT(*) n FROM responses WHERE status='held'") + await one("SELECT COUNT(DISTINCT target_id) n FROM reports WHERE status='open' AND target_type='response'"),
      },
      // Aggregate engagement, from rows that already exist. Nothing here is tied to a visitor: no ids, no
      // sessions, no retention by person. "Reached" means a letter, at least a week old, that has a
      // published response or echo. The console never reads the private read counter (a test enforces that).
      engagement: await (async () => {
        const cutoff = dayOf(c.now - 7 * 86400_000);
        const old = await one("SELECT COUNT(*) n FROM letters WHERE status='published' AND demo=0 AND published_day <= ?", cutoff);
        const reached = await one(
          `SELECT COUNT(*) n FROM letters l WHERE l.status='published' AND l.demo=0 AND l.published_day <= ?
             AND (EXISTS (SELECT 1 FROM responses r WHERE r.letter_id=l.id AND r.status='published')
               OR EXISTS (SELECT 1 FROM letters e WHERE e.echo_of=l.id AND e.status='published'))`, cutoff);
        const real = await one("SELECT COUNT(*) n FROM letters WHERE status='published' AND demo=0");
        const echoes = await one("SELECT COUNT(*) n FROM letters WHERE status='published' AND demo=0 AND echo_of IS NOT NULL");
        const sealedReal = await one("SELECT COUNT(*) n FROM letters WHERE status='sealed' AND demo=0");
        return {
          lettersAtLeastAWeekOld: old,
          reachedWithinAWeek: reached,
          reachedShare: old ? Math.round((reached / old) * 100) : null,
          echoShare: real ? Math.round((echoes / real) * 100) : null,
          sealedCapsules: sealedReal,
        };
      })(),
      // The only thing the console can say about private libraries: how many opaque rows exist.
      encryptedBackups: await one('SELECT COUNT(*) n FROM library'),
      byCategory: byCat,
      publishedPerDay: perDay,
    });
  }));

  // ---------- moderation queue: ONLY held or reported public content ----------
  route('GET', '/admin/api/queue', 'admin-session', guarded(async () => {
    const letters = await db.all(
      `SELECT id, title, body, category, status, published_day, hold_reason, demo FROM letters
       WHERE status='held' OR (status IN ('published','sealed') AND id IN (SELECT target_id FROM reports WHERE target_type='letter' AND status='open'))
       ORDER BY seq LIMIT 50`);
    const responses = await db.all(
      `SELECT id, letter_id, kind, body, status, published_day, hold_reason FROM responses
       WHERE status='held' OR (status='published' AND id IN (SELECT target_id FROM reports WHERE target_type='response' AND status='open'))
       ORDER BY seq LIMIT 50`);
    const reports = await db.all("SELECT target_type, target_id, reason, note, created_day FROM reports WHERE status='open' ORDER BY id LIMIT 300");
    const rep = (t, id) => reports.filter((r) => r.target_type === t && r.target_id === id).map((r) => ({ reason: r.reason, note: r.note, day: r.created_day }));
    return json({
      letters: letters.map((l) => ({ ...l, reports: rep('letter', l.id) })),
      responses: responses.map((r) => ({ ...r, reports: rep('response', r.id) })),
    });
  }));

  route('POST', '/admin/api/queue/:type/:id/:action', 'admin-session', guarded(async (c) => {
    const { type, id, action } = c.params;
    need(['letter', 'response'].includes(type) && ['approve', 'remove', 'dismiss', 'care'].includes(action), 422, 'bad_request', 'Unknown action.');
    const table = type === 'letter' ? 'letters' : 'responses';
    const row = type === 'letter'
      ? await db.first('SELECT id, status, release_day, pub_order FROM letters WHERE id=?', id)
      : await db.first('SELECT id, status FROM responses WHERE id=?', id);
    need(row, 404, 'not_found', 'Not found.');
    if (action === 'approve' || action === 'dismiss') {
      if (type === 'letter') {
        const sealed = row.release_day && row.release_day > c.day;
        const next = row.status === 'held' ? (sealed ? 'sealed' : 'published') : row.status;
        const order = next === 'published' && !row.pub_order ? await nextOrder() : row.pub_order;
        await db.run("UPDATE letters SET status=?, pub_order=?, hold_reason='' WHERE id=?", next, order, id);
      } else {
        await db.run("UPDATE responses SET status=CASE WHEN status='held' THEN 'published' ELSE status END, hold_reason='' WHERE id=?", id);
      }
      await db.run("UPDATE reports SET status='dismissed' WHERE target_type=? AND target_id=? AND status='open'", type, id);
    } else if (action === 'care') {
      need(type === 'letter', 422, 'bad_request', 'Only letters can carry a support note.');
      await db.run("UPDATE letters SET care=1, status=CASE WHEN status='held' THEN 'published' ELSE status END, pub_order=COALESCE(pub_order, ?) WHERE id=?", await nextOrder(), id);
      await db.run("UPDATE reports SET status='actioned' WHERE target_type='letter' AND target_id=? AND status='open'", id);
    } else {
      // Remove: erase the content itself (not just hide it). content_hash stays so the same
      // text cannot simply be re-posted; it cannot be reversed into text.
      if (type === 'letter') {
        await db.run("UPDATE letters SET title='', body='', status='removed', care=0, pub_order=NULL WHERE id=?", id);
        await db.run("UPDATE responses SET body='', status='removed' WHERE letter_id=?", id);
        await db.run('DELETE FROM daily WHERE letter_id=?', id);
      } else {
        await db.run("UPDATE responses SET body='', status='removed' WHERE id=?", id);
      }
      await db.run("UPDATE reports SET status='actioned' WHERE target_type=? AND target_id=? AND status='open'", type, id);
    }
    if (action === 'remove') await db.scrub?.();
    await audit(c, `${type}:${action}`, id);
    return json({ ok: true });
  }));

  // ---------- letter of the day: a hand-picked pool ----------
  // Public text only (title and category). When the pool has nothing left to show, the site falls back to any eligible letter.
  route('GET', '/admin/api/curated', 'admin-session', guarded(async () => {
    const rows = await db.all(
      `SELECT id, title, category, published_day, LENGTH(body) len, id IN (SELECT letter_id FROM curated) pinned FROM letters
       WHERE status='published' AND care=0 AND allow_feature=1 AND LENGTH(body) >= 200 ORDER BY pub_order DESC LIMIT 80`);
    return json({ items: rows.map((r) => ({ id: r.id, title: r.title, category: r.category, day: r.published_day, pinned: !!r.pinned })) });
  }));

  route('POST', '/admin/api/curated/:id', 'admin-session', guarded(async (c) => {
    const b = await readBody(c, 512);
    const row = await db.first("SELECT id FROM letters WHERE id=? AND status='published' AND care=0 AND allow_feature=1", c.params.id);
    need(row, 404, 'not_found', 'That letter can’t be picked. It has to be published and allowed to be featured.');
    if (b.pinned === false) await db.run('DELETE FROM curated WHERE letter_id=?', row.id);
    else await db.run('INSERT OR IGNORE INTO curated(letter_id, added_day) VALUES(?,?)', row.id, c.day);
    await audit(c, b.pinned === false ? 'curated:remove' : 'curated:add', row.id);
    return json({ ok: true });
  }));

  // ---------- categories & settings ----------
  route('GET', '/admin/api/categories', 'admin-session', guarded(async () =>
    json({ categories: await db.all('SELECT slug,label,blurb,color,sort,active FROM categories ORDER BY sort, label') })));

  route('POST', '/admin/api/categories', 'admin-session', guarded(async (c) => {
    const b = await readBody(c, 4096);
    need(typeof b.slug === 'string' && /^[a-z][a-z0-9-]{1,23}$/.test(b.slug), 422, 'bad_slug', 'Slug: lowercase letters, numbers and dashes.');
    need(typeof b.label === 'string' && b.label.trim().length >= 2 && b.label.length <= 40, 422, 'bad_label', 'Label: 2 to 40 characters.');
    const blurb = String(b.blurb ?? '').slice(0, 120);
    const color = ['yellow', 'pink', 'blue', 'green', 'orange', 'purple'].includes(b.color) ? b.color : 'yellow';
    const exists = await db.first('SELECT 1 x FROM categories WHERE slug=?', b.slug);
    if (exists) {
      await db.run('UPDATE categories SET label=?, blurb=?, color=?, sort=?, active=? WHERE slug=?', b.label.trim(), blurb, color, Number(b.sort) || 0, b.active === false ? 0 : 1, b.slug);
    } else {
      await db.run('INSERT INTO categories(slug,label,blurb,color,sort,active) VALUES(?,?,?,?,?,?)', b.slug, b.label.trim(), blurb, color, Number(b.sort) || 99, b.active === false ? 0 : 1);
    }
    await audit(c, 'category:save', b.slug);
    return json({ ok: true });
  }));

  route('GET', '/admin/api/settings', 'admin-session', guarded(async () => json({ settings: await settings(true), rules: SETTING_RULES })));

  route('PUT', '/admin/api/settings', 'admin-session', guarded(async (c) => {
    const b = await readBody(c, 8192);
    const changed = [];
    for (const [k, v] of Object.entries(b)) {
      if (k === 'blocked_terms') {
        need(typeof v === 'string' && v.length <= 2000, 422, 'bad_setting', 'Blocked terms: up to 2000 characters.');
        await db.run('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, v.toLowerCase());
        changed.push(k);
        continue;
      }
      const rule = SETTING_RULES[k];
      need(rule, 422, 'bad_setting', `Unknown setting: ${k}`);
      const n = Number(v);
      need(Number.isFinite(n) && n >= rule[0] && n <= rule[1], 422, 'bad_setting', `${k} must be between ${rule[0]} and ${rule[1]}.`);
      await db.run('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, String(Math.round(n)));
      changed.push(k);
    }
    bustSettings();
    await audit(c, 'settings:update', changed.join(','));
    return json({ ok: true, settings: await settings(true) });
  }));

  // ---------- health: operational facts, no user data ----------
  route('GET', '/admin/api/health', 'admin-session', guarded(async (c) => {
    let sizeBytes = null;
    try {
      const p = await db.first('PRAGMA page_count'); const s = await db.first('PRAGMA page_size');
      sizeBytes = Number(p.page_count) * Number(s.page_size);
    } catch { /* D1 does not expose pragmas */ }
    const meta = async (k) => (await db.first('SELECT v FROM meta WHERE k=?', k))?.v ?? null;
    const S = await settings();
    return json({
      ok: true,
      uptimeSeconds: typeof process !== 'undefined' && process.uptime ? Math.round(process.uptime()) : null,
      runtime: typeof process !== 'undefined' ? `node ${process.version}` : 'workers',
      database: { kind: db.kind, sizeBytes, schemaVersion: Number(await meta('schema_version')) },
      lastBackupDay: await meta('last_backup_day'),
      configured: {
        serverSecret: true,
        adminSecret: configured(),
        adminTotp: !!env.ADMIN_TOTP_SECRET,
        publicOrigin: !!env.PUBLIC_ORIGIN,
        secureCookies: env.SECURE_COOKIES === '1' || env.NODE_ENV === 'production',
      },
      abusePrevention: { powBits: S.pow_bits, holdLinks: !!S.hold_links, autoHoldReports: S.auto_hold_reports, lettersPerHour: S.rl_letter_hour, lettersPerDay: S.rl_letter_day },
    });
  }));

  route('GET', '/admin/api/audit', 'admin-session', guarded(async () =>
    json({ entries: await db.all('SELECT day, action, target, detail FROM admin_audit ORDER BY id DESC LIMIT 60') })));

  route('POST', '/admin/api/purge-examples', 'admin-session', guarded(async (c) => {
    const ids = (await db.all('SELECT id FROM letters WHERE demo=1')).map((r) => r.id);
    for (const id of ids) {
      await db.run('DELETE FROM responses WHERE letter_id=?', id);
      await db.run('DELETE FROM daily WHERE letter_id=?', id);
    }
    await db.run('DELETE FROM letters WHERE demo=1');
    await db.scrub?.();
    await audit(c, 'purge-examples', '', String(ids.length));
    return json({ ok: true, removed: ids.length });
  }));

  // What this console structurally cannot do, shown in the UI so the boundary is visible.
  route('GET', '/admin/api/boundaries', 'admin-session', guarded(async () => json({
    cannot: [
      'Read, list or search anyone’s private library (the server only holds ciphertext it has no key for).',
      'See which letters a person wrote, saved or answered. No identity exists on the server to look up.',
      'Link two letters or responses to the same person. Each uses an unrelated random credential.',
      'Read drafts (they stay in the browser, or inside the encrypted backup).',
      'Recover or reset a recovery key (it is never sent to the server).',
      'See IP addresses (they are never stored; only a daily-rotating hashed bucket lives for ≤ 1 day).',
    ],
    can: [
      'See counts and aggregates.',
      'Read letters and responses that are held for review or have been reported. Public text only.',
      'Approve, remove or dismiss those items; manage categories and abuse-prevention settings.',
    ],
  })));
}

export { SETTING_RULES, DEFAULT_SETTINGS, isRealDay };
