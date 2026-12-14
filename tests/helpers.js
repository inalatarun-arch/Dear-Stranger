import { randomBytes, createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openNodeDb } from '../server/db-node.js';
import { createApp } from '../server/app.js';
import { b64u } from '../server/util.js';

export const ADMIN_SECRET = 'test-admin-secret-' + randomBytes(8).toString('hex');
export const adminHash = (s) => createHash('sha256').update('elsewhere/admin/v1:' + s).digest('hex');
export const randomToken = () => b64u.enc(randomBytes(32));

export const LONG = (extra = '') =>
  `I never told you how much the winter of that year mattered to me. ${extra} You left a scarf on the back of my chair and I wore it until the wool went thin, ` +
  `and I still do not know whether you meant to leave it. Some nights I rehearse the conversation we never had.`;

export async function makeApp({ file = false, env = {}, settings = {}, startTime = Date.UTC(2026, 11, 14, 12, 0, 0) } = {}) {
  let dir = null;
  let db;
  if (file) { dir = mkdtempSync(join(tmpdir(), 'elsewhere-')); db = openNodeDb(join(dir, 'e.db')); } else db = openNodeDb(':memory:');
  const logs = [];
  const clock = { t: startTime, now() { return this.t; }, advanceDays(n) { this.t += n * 86400_000; } };
  const fullEnv = { SERVER_SECRET: randomBytes(32).toString('hex'), ADMIN_SECRET_SHA256: adminHash(ADMIN_SECRET), ...env };
  const app = await createApp({ db, env: fullEnv, now: () => clock.now(), log: (e) => logs.push(e) });
  await db.run("UPDATE settings SET v='4' WHERE k='pow_bits'");
  for (const [k, v] of Object.entries(settings)) await db.run('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, String(v));
  const call = async (method, path, { body, headers = {}, ip = '203.0.113.7' } = {}) => {
    const h = new Headers(headers);
    let payload;
    if (body !== undefined) { h.set('content-type', 'application/json'); payload = typeof body === 'string' ? body : JSON.stringify(body); }
    const res = await app(new Request('http://localhost:3000' + path, { method, headers: h, body: payload }), { ip });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json: data, text, headers: res.headers };
  };
  const pow = async (ip) => {
    const { json: ch } = await call('POST', '/api/challenge', { ip });
    for (let n = 0; ; n++) {
      const d = createHash('sha256').update(`${ch.challenge}:${n}`).digest();
      let bits = 0;
      for (const b of d) { if (b === 0) { bits += 8; continue; } bits += Math.clz32(b) - 24; break; }
      if (bits >= ch.bits) return { challenge: ch.challenge, nonce: String(n) };
    }
  };
  const writeLetter = async (over = {}, ip) => {
    const authorToken = over.authorToken || randomToken();
    const r = await call('POST', '/api/letters', {
      ip,
      body: { title: 'Winter', body: LONG(over._salt || randomBytes(4).toString('hex')), category: 'unsent', authorToken, pow: await pow(ip), ...over },
    });
    return { ...r, authorToken };
  };
  const adminLogin = async () => {
    const r = await call('POST', '/admin/api/login', { body: { secret: ADMIN_SECRET }, headers: { 'x-elsewhere-admin': '1' } });
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    return { r, headers: { cookie, 'x-elsewhere-admin': '1' } };
  };
  return {
    app, db, call, pow, writeLetter, adminLogin, logs, clock, dir, env: fullEnv,
    async close() { await db.close(); if (dir) rmSync(dir, { recursive: true, force: true }); },
  };
}
