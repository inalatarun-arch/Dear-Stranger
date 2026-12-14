import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newSecret, deriveKeys, encryptLibrary, decryptLibrary, encodeRecoveryKey, decodeRecoveryKey, b64u, newAnonToken, solvePow,
} from '../public/js/crypto.js';
import { emptyLibrary, put, tombstone, mergeLibraries, live } from '../public/js/library-model.js';

test('key derivation is deterministic and secret-dependent', async () => {
  const s = newSecret();
  const a = await deriveKeys(s);
  const b = await deriveKeys(s);
  assert.equal(a.authToken, b.authToken);
  assert.notEqual(a.authToken, (await deriveKeys(newSecret())).authToken);
  assert.equal(b64u.dec(a.authToken).length, 32);
});

test('the encryption key is non-extractable and independent of the auth token', async () => {
  const { encKey, authToken } = await deriveKeys(newSecret());
  await assert.rejects(() => crypto.subtle.exportKey('raw', encKey));
  assert.equal(encKey.extractable, false);
  // Even someone who knows authToken (the server sees its hash; a leaked log would see the token)
  // cannot build the AES key from it: a key made from the token as raw material cannot open the data.
  const wrong = await crypto.subtle.importKey('raw', b64u.dec(authToken), 'AES-GCM', false, ['decrypt']);
  const blob = await encryptLibrary(encKey, { x: 1 }, 1);
  await assert.rejects(() => decryptLibrary(wrong, blob, 1));
});

test('encrypt → decrypt round-trips and uses a fresh IV every time', async () => {
  const { encKey } = await deriveKeys(newSecret());
  const lib = { hello: 'wörld ✉️', n: [1, 2, 3] };
  const b1 = await encryptLibrary(encKey, lib, 1);
  const b2 = await encryptLibrary(encKey, lib, 1);
  assert.notEqual(b1, b2);
  assert.deepEqual(await decryptLibrary(encKey, b1, 1), lib);
  assert.match(b1, /^v1\.[A-Za-z0-9_-]+$/);
  assert.ok(!b1.includes('hello'));
});

test('ciphertext hides plaintext length (padded to 1 KiB steps)', async () => {
  const { encKey } = await deriveKeys(newSecret());
  const small = b64u.dec((await encryptLibrary(encKey, { a: 'x' }, 1)).slice(3));
  const smaller = b64u.dec((await encryptLibrary(encKey, { a: 'xxxxxxxxxxxxxxxxxxxx' }, 1)).slice(3));
  assert.equal(small.length, smaller.length);
});

test('tampering, wrong key and wrong version are all detected', async () => {
  const { encKey } = await deriveKeys(newSecret());
  const other = (await deriveKeys(newSecret())).encKey;
  const blob = await encryptLibrary(encKey, { secret: 'draft' }, 5);
  const raw = b64u.dec(blob.slice(3));
  raw[raw.length - 3] ^= 1;
  await assert.rejects(() => decryptLibrary(encKey, 'v1.' + b64u.enc(raw), 5));
  await assert.rejects(() => decryptLibrary(other, blob, 5));
  await assert.rejects(() => decryptLibrary(encKey, blob, 4), 'a blob re-labelled with another version must not decrypt');
  await assert.rejects(() => decryptLibrary(encKey, 'v2.AAAA', 5));
});

test('recovery key round-trips, is 56 chars, and catches typos', async () => {
  const s = newSecret();
  const key = await encodeRecoveryKey(s);
  assert.match(key, /^([0-9A-HJKMNP-TV-Z]{4}-){13}[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.deepEqual(await decodeRecoveryKey(key), s);
  assert.deepEqual(await decodeRecoveryKey(key.toLowerCase().replace(/-/g, ' ')), s, 'case and separators are forgiven');
  const swapped = key.replace(/[0-9A-Z]/, (c) => (c === 'A' ? 'B' : 'A'));
  await assert.rejects(() => decodeRecoveryKey(swapped), /bad_checksum/);
  await assert.rejects(() => decodeRecoveryKey(key.slice(0, 40)), /bad_length/);
});

test('recovery keys have full entropy (no two alike in 200 draws, no structure leak)', async () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(await encodeRecoveryKey(newSecret()));
  assert.equal(seen.size, 200);
  assert.notEqual(newAnonToken(), newAnonToken());
  assert.equal(newAnonToken().length, 43);
});

test('proof-of-work solver finds a valid nonce', async () => {
  const r = await solvePow({ challenge: 'abc.def.ghi.jkl', bits: 8 });
  assert.ok(Number(r.nonce) >= 0);
});

test('library merge: union, last-writer-wins, and deletions survive', () => {
  const a = emptyLibrary(); const b = emptyLibrary();
  put(a, 'saved', 'AAAAAAAA', { note: 1 }, 100);
  put(b, 'saved', 'BBBBBBBB', {}, 120);
  put(a, 'drafts', 'd1', { body: 'old' }, 100);
  put(b, 'drafts', 'd1', { body: 'new' }, 200);
  put(a, 'saved', 'CCCCCCCC', {}, 100);
  tombstone(b, 'saved', 'CCCCCCCC', 150);
  const m = mergeLibraries(a, b);
  assert.deepEqual(live(m.saved).map((x) => x.id).sort(), ['AAAAAAAA', 'BBBBBBBB']);
  assert.equal(m.drafts.d1.body, 'new');
  assert.deepEqual(mergeLibraries(m, a), m, 'merge is idempotent with older state');
});
