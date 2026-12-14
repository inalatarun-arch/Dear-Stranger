// Small, dependency-free helpers shared by the server code.
// Only Web-standard APIs (crypto.subtle, TextEncoder, atob/btoa) so the same code
// can run on Node and on Cloudflare Workers.

const enc = new TextEncoder();

export const b64u = {
  enc(bytes) {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  dec(str) {
    const p = str.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(p + '='.repeat((4 - (p.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  },
};

export const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
export const fromHex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));

export async function sha256Hex(input) {
  const data = typeof input === 'string' ? enc.encode(input) : input;
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
}

export async function hmacHex(keyBytes, message) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return toHex(new Uint8Array(sig));
}

/** Constant-time string comparison (length is not secret here). */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const A = enc.encode(a);
  const B = enc.encode(b);
  let diff = A.length ^ B.length;
  const n = Math.max(A.length, B.length);
  for (let i = 0; i < n; i++) diff |= (A[i] ?? 0) ^ (B[i] ?? 0);
  return diff === 0;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** Random Crockford-base32 id. 256 % 32 === 0, so there is no modulo bias. */
export function randomId(n = 8) {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  let s = '';
  for (const x of bytes) s += CROCKFORD[x & 31];
  return s;
}
export const ID_RE = /^[0-9A-HJKMNP-TV-Z]{8}$/;
export const refOf = (id) => `${id.slice(0, 4)}-${id.slice(4)}`;

export const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
export function isRealDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
export function addYears(day, years) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString().slice(0, 10);
}

/**
 * Normalise user text. Removes control characters and invisible/bidi-override
 * characters (used for "trojan source" style tricks) but deliberately KEEPS
 * U+200C / U+200D, which are meaningful in Indic scripts and emoji sequences.
 */
export function cleanText(input, { multiline = true, max = 12000 } = {}) {
  if (typeof input !== 'string') return null;
  let t = input.normalize('NFC').replace(/\r\n?/g, '\n');
  // eslint-disable-next-line no-control-regex
  t = t.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​⁠﻿‪-‮⁦-⁩]/g, '');
  if (!multiline) t = t.replace(/\s+/g, ' ');
  else t = t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  t = t.trim();
  if ([...t].length > max) return null;
  return t;
}

export const wordCount = (t) => (t.match(/[\p{L}\p{N}'’]+/gu) || []).length;

export function excerpt(body, n = 220) {
  const flat = body.replace(/\s+/g, ' ').trim();
  const chars = [...flat];
  if (chars.length <= n) return flat;
  const cut = chars.slice(0, n).join('');
  return `${cut.replace(/\s+\S*$/, '')}…`;
}

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** Validate an anonymous token: 32 random bytes as base64url (43 chars). */
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
