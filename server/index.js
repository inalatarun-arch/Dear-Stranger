// Node.js adapter: HTTP server + static files + environment handling.
// Zero dependencies. Run: node --no-warnings server/index.js

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, normalize, extname, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
import { openNodeDb } from './db-node.js';
import { createApp, SECURITY_HEADERS } from './app.js';
import { seedExamples } from './seed.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = join(ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};

/** Reads settings from env. In development a throw-away secret is generated and kept in data/. */
export function loadEnv(dataDir, base = process.env) {
  const env = { ...base };
  if (!env.SERVER_SECRET) {
    if (env.NODE_ENV === 'production') throw new Error('SERVER_SECRET is required in production (64+ hex chars).');
    const f = join(dataDir, 'dev-secret');
    mkdirSync(dataDir, { recursive: true });
    if (!existsSync(f)) writeFileSync(f, randomBytes(32).toString('hex'), { mode: 0o600 });
    env.SERVER_SECRET = readFileSync(f, 'utf8').trim();
    console.warn('[dear-stranger] Using a development SERVER_SECRET from data/dev-secret. Set SERVER_SECRET in production.');
  }
  return env;
}

/** SHA-256 manifest of every shipped file, so anyone can compare what they are served to the source. */
export function makeManifest(dir = PUBLIC_DIR) {
  const files = {};
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else files['/' + p.slice(dir.length + 1).split(sep).join('/')] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  const all = createHash('sha256').update(JSON.stringify(Object.entries(files).sort())).digest('hex');
  return { algorithm: 'sha256', note: 'Hashes of every file this server serves. Compare with the open-source repository.', combined: all, files };
}

async function readBodyLimited(req, max) {
  const chunks = []; let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > max) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

export async function startServer({ port = 3000, dataDir = join(ROOT, 'data'), env: envIn, log, host = '127.0.0.1' } = {}) {
  const env = loadEnv(dataDir, envIn);
  const db = openNodeDb(join(dataDir, 'dear-stranger.db'));
  let manifest = null;
  env.buildManifest = async () => (manifest ??= makeManifest());
  const logger = log ?? ((e) => { if (e.status >= 500 || e.level === 'error') console.error(JSON.stringify(e)); });
  const app = await createApp({ db, env, log: logger });
  const trustProxy = env.TRUST_PROXY === '1';
  const prod = env.NODE_ENV === 'production';
  // Fictional, labelled example letters make a fresh install explorable. Off in production unless SEED_EXAMPLES=1.
  if (env.SEED_EXAMPLES === '1' || (!prod && env.SEED_EXAMPLES !== '0')) await seedExamples(db);

  const server = createServer(async (req, res) => {
    try {
      const ip = trustProxy ? (req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress) : req.socket.remoteAddress;
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin/api/');
      const headers = { ...SECURITY_HEADERS };
      if (prod || env.FORCE_HSTS === '1') headers['strict-transport-security'] = 'max-age=63072000; includeSubDomains';

      if (isApi) {
        const method = req.method;
        const body = method === 'GET' || method === 'HEAD' ? undefined : await readBodyLimited(req, 820 * 1024);
        const h = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (v != null) h.set(k, Array.isArray(v) ? v.join(', ') : v);
        const request = new Request(url, { method, headers: h, body });
        const r = await app(request, { ip: ip || '0.0.0.0' });
        r.headers.forEach((v, k) => headers[k] = v);
        const setCookie = r.headers.get('set-cookie');
        if (setCookie) headers['set-cookie'] = setCookie;
        res.writeHead(r.status, headers);
        res.end(Buffer.from(await r.arrayBuffer()));
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { ...headers, allow: 'GET, HEAD' }); res.end(); return;
      }
      if (url.pathname === '/build.json') {
        res.writeHead(200, { ...headers, 'content-type': MIME['.json'], 'cache-control': 'no-cache' });
        res.end(JSON.stringify(await env.buildManifest())); return;
      }

      let rel = decodeURIComponent(url.pathname);
      if (rel.includes('\0')) { res.writeHead(400, headers); res.end(); return; }
      let file = normalize(join(PUBLIC_DIR, rel));
      if (!file.startsWith(PUBLIC_DIR + sep) && file !== PUBLIC_DIR) { res.writeHead(403, headers); res.end(); return; }
      let isAsset = true;
      const st = await stat(file).catch(() => null);
      if (!st || st.isDirectory()) {
        isAsset = false;
        file = join(PUBLIC_DIR, rel === '/admin' || rel.startsWith('/admin/') ? 'admin.html' : 'index.html');
        if (extname(rel) && !st) { res.writeHead(404, { ...headers, 'content-type': 'text/plain' }); res.end('Not found'); return; }
      }
      const data = await readFile(file);
      const ext = extname(file);
      const etag = `"${createHash('sha256').update(data).digest('hex').slice(0, 24)}"`;
      const cc = ext === '.woff' || ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache';
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ...headers, etag, 'cache-control': cc }); res.end(); return; }
      res.writeHead(isAsset || true ? 200 : 404, { ...headers, 'content-type': MIME[ext] || 'application/octet-stream', etag, 'cache-control': cc });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (e) {
      const status = e && e.status === 413 ? 413 : 500;
      if (!res.headersSent) res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: status === 413 ? 'too_large' : 'server_error' }));
    }
  });
  await new Promise((r) => server.listen(port, host, r));
  const actual = server.address().port;
  return {
    port: actual, app, db, env, server,
    url: `http://${host}:${actual}`,
    async close() { await new Promise((r) => server.close(r)); await db.close(); },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const s = await startServer({ port, host: process.env.HOST || '127.0.0.1' });
  console.log(`Dear Stranger is listening on ${s.url}`);
}
