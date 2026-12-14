// Client-side cryptography for Elsewhere. Runs unchanged in browsers and in Node 22
// (tests import this very file). Uses only the Web Crypto API, no third-party code.
//
// KEY HIERARCHY
//   secret S  (32 random bytes, generated on the device, never sent anywhere)
//    ├─ HKDF(S, "…/library-auth") → authToken   (sent as a bearer token; the server stores only its SHA-256)
//    └─ HKDF(S, "…/library-enc")  → AES-256-GCM key (non-extractable CryptoKey; never leaves this module)
//
// The server therefore holds: a hash of authToken, and ciphertext. It cannot derive the
// encryption key from either, because HKDF outputs for different `info` labels are
// independent: learning authToken (or its hash) reveals nothing about the AES key.

const te = new TextEncoder();
const td = new TextDecoder();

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

export const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
export const newSecret = () => randomBytes(32);
/** Fresh random credential for one letter / response (43 base64url chars). Never derived from S. */
export const newAnonToken = () => b64u.enc(randomBytes(32));

const SALT = te.encode('elsewhere/v1');
const INFO_AUTH = te.encode('elsewhere/v1/library-auth');
const INFO_ENC = te.encode('elsewhere/v1/library-enc');
const AAD_PREFIX = 'elsewhere/library/v1:';
const PAD = 1024;

export async function deriveKeys(secret) {
  if (!(secret instanceof Uint8Array) || secret.length !== 32) throw new Error('secret must be 32 bytes');
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const authBits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: SALT, info: INFO_AUTH }, base, 256);
  const encKey = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: SALT, info: INFO_ENC }, base,
    { name: 'AES-GCM', length: 256 }, false /* non-extractable */, ['encrypt', 'decrypt']);
  return { authToken: b64u.enc(new Uint8Array(authBits)), encKey };
}

function pad(bytes) {
  const total = Math.ceil((bytes.length + 4) / PAD) * PAD;
  const out = new Uint8Array(total);
  new DataView(out.buffer).setUint32(0, bytes.length);
  out.set(bytes, 4);
  return out;
}
function unpad(bytes) {
  const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  if (n > bytes.length - 4) throw new Error('corrupt');
  return bytes.slice(4, 4 + n);
}

/** Encrypt the library. `version` is the version the server will assign (bound as AAD). */
export async function encryptLibrary(encKey, library, version) {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: te.encode(AAD_PREFIX + version) }, encKey, pad(te.encode(JSON.stringify(library)))));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv); out.set(ct, iv.length);
  return `v1.${b64u.enc(out)}`;
}

export async function decryptLibrary(encKey, blob, version) {
  if (typeof blob !== 'string' || !blob.startsWith('v1.')) throw new Error('unsupported format');
  const raw = b64u.dec(blob.slice(3));
  if (raw.length < 12 + 16) throw new Error('corrupt');
  const pt = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: te.encode(AAD_PREFIX + version) }, encKey, raw.slice(12)));
  return JSON.parse(td.decode(unpad(pt)));
}

// ---------- recovery key: 32 secret bytes + 3 checksum bytes → 56 Crockford-base32 chars ----------
const ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function toBase32(bytes) {
  let bits = ''; let out = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += ALPHA[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}
function fromBase32(str) {
  let bits = '';
  for (const ch of str) {
    const v = ALPHA.indexOf(ch);
    if (v < 0) throw new Error('bad_char');
    bits += v.toString(2).padStart(5, '0');
  }
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return new Uint8Array(out);
}
async function checksum(secret) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([...te.encode('elsewhere/v1/check'), ...secret]))).slice(0, 3);
}

export async function encodeRecoveryKey(secret) {
  const all = new Uint8Array(35);
  all.set(secret); all.set(await checksum(secret), 32);
  return toBase32(all).match(/.{4}/g).join('-');
}

export async function decodeRecoveryKey(text) {
  const norm = String(text).toUpperCase().replace(/[\s-]+/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (norm.length !== 56) throw new Error('bad_length');
  const all = fromBase32(norm);
  const secret = all.slice(0, 32);
  const sum = await checksum(secret);
  if (sum[0] !== all[32] || sum[1] !== all[33] || sum[2] !== all[34]) throw new Error('bad_checksum');
  return secret;
}

// ---------- proof of work (bot friction without third-party captchas) ----------
function zeroBits(bytes) {
  let n = 0;
  for (const b of bytes) {
    if (b === 0) { n += 8; continue; }
    n += Math.clz32(b) - 24;
    break;
  }
  return n;
}
export async function solvePow({ challenge, bits }) {
  const BATCH = 128;
  for (let base = 0; ; base += BATCH) {
    const hashes = await Promise.all(Array.from({ length: BATCH }, (_, i) =>
      crypto.subtle.digest('SHA-256', te.encode(`${challenge}:${base + i}`))));
    for (let i = 0; i < BATCH; i++) if (zeroBits(new Uint8Array(hashes[i])) >= bits) return { challenge, nonce: String(base + i) };
  }
}
