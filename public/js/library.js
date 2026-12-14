// The private library: what you've written, saved, responded to, and drafted.
// It lives on this device. If (and only if) you turn on backup, an AES-256-GCM encrypted copy
// is stored on the server under a key the server never sees.
import {
  newSecret, newAnonToken, deriveKeys, encryptLibrary, decryptLibrary, encodeRecoveryKey, decodeRecoveryKey, randomBytes, b64u,
} from './crypto.js';
import { emptyLibrary, mergeLibraries, live, put, tombstone } from './library-model.js';
import { kvGet, kvSet, kvClear, persistent } from './store.js';
import { api, ApiError } from './api.js';

export { live };
const listeners = new Set();
export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach((fn) => { try { fn(); } catch { /* ignore */ } });

const S = { ready: false, secret: null, keys: null, lib: emptyLibrary(), backup: { on: false, version: 0 }, syncing: false, error: null, timer: null, dirty: false };

export const isPersistent = () => persistent;
export const state = () => ({ backup: { ...S.backup }, syncing: S.syncing, error: S.error, hasIdentity: !!S.secret });
export const library = () => S.lib;

export async function init() {
  if (S.ready) return;
  const secret = await kvGet('secret');
  if (secret instanceof Uint8Array && secret.length === 32) { S.secret = secret; S.keys = await deriveKeys(secret); }
  const lib = await kvGet('library');
  if (lib && lib.v === 1) S.lib = mergeLibraries(emptyLibrary(), lib);
  const b = await kvGet('backup');
  if (b && typeof b.version === 'number') S.backup = { on: !!b.on, version: b.version };
  S.ready = true;
  if (S.backup.on && S.keys) pull().catch(() => {});
}

/** A secret is created the first time you actually keep something (not when you merely browse). */
async function ensureIdentity() {
  if (S.secret) return;
  S.secret = newSecret();
  S.keys = await deriveKeys(S.secret);
  await kvSet('secret', S.secret);
}

async function persist() {
  await kvSet('library', S.lib);
  await kvSet('backup', S.backup);
}

export async function mutate(fn) {
  await ensureIdentity();
  fn(S.lib);
  await persist();
  emit();
  if (S.backup.on) scheduleSync();
}

// ───────── convenience mutations ─────────
export const uid = () => b64u.enc(randomBytes(9));

export async function beginWrite({ title, category, body }) {
  const token = newAnonToken();
  const key = `pending:${uid()}`;
  // The token is saved BEFORE anything is sent, so a dropped connection can never orphan a letter you can't delete.
  await mutate((l) => put(l, 'written', key, { token, title, category, body, pending: true }));
  return { key, token };
}
export async function finishWrite(pendingKey, { id, ref, status, releaseDay, day }) {
  await mutate((l) => {
    const e = l.written[pendingKey];
    put(l, 'written', id, { token: e.token, title: e.title, category: e.category, body: e.body, ref, status, releaseDay: releaseDay || null, day });
    tombstone(l, 'written', pendingKey);
  });
}
export const abandonWrite = (key) => mutate((l) => tombstone(l, 'written', key));
export const tokenFor = (letterId) => { const e = S.lib.written[letterId]; return e && !e.del ? e.token : null; };
export const responseTokenFor = (responseId) => { const e = S.lib.responses[responseId]; return e && !e.del ? e.token : null; };
export const isSaved = (id) => !!(S.lib.saved[id] && !S.lib.saved[id].del);
export const toggleSaved = (id) => mutate((l) => (isSaved(id) ? tombstone(l, 'saved', id) : put(l, 'saved', id, {})));
export const noteResponse = (responseId, { letterId, token, text }) => mutate((l) => put(l, 'responses', responseId, { letterId, token, text }));
export const forgetResponse = (responseId) => mutate((l) => tombstone(l, 'responses', responseId));
export const forgetWritten = (id) => mutate((l) => tombstone(l, 'written', id));
export const saveDraft = (id, d) => mutate((l) => put(l, 'drafts', id, d));
export const deleteDraft = (id) => mutate((l) => tombstone(l, 'drafts', id));
// Private notes: finished writing you chose to keep for yourself. They never leave this device
// unless you turn on encrypted backup, and then only as ciphertext.
export const saveNote = (id, n) => mutate((l) => put(l, 'notes', id, n));
export const deleteNote = (id) => mutate((l) => tombstone(l, 'notes', id));
export const getNote = (id) => { const e = S.lib.notes[id]; return e && !e.del ? e : null; };
/** Remember what you last saw for one of your letters (local only; no server involvement). */
export const markSeen = (id, fields) => mutate((l) => { const e = l.written[id]; if (e && !e.del) l.written[id] = { ...e, ...fields, at: Date.now() }; });
export const getDraft = (id) => { const e = S.lib.drafts[id]; return e && !e.del ? e : null; };

// ───────── recovery key & backup ─────────
export async function recoveryKey() { await ensureIdentity(); return encodeRecoveryKey(S.secret); }

function scheduleSync() { S.dirty = true; clearTimeout(S.timer); S.timer = setTimeout(() => sync().catch(() => {}), 1500); }
const bearer = () => ({ authorization: `Bearer ${S.keys.authToken}` });

async function tryDecrypt(blob, version) {
  try { return await decryptLibrary(S.keys.encKey, blob, version); } catch { return null; }
}

/** Push the library; if another device wrote first (409), merge both and try again. */
export async function sync() {
  if (!S.backup.on || !S.keys || S.syncing) return;
  S.syncing = true; S.error = null; emit();
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const blob = await encryptLibrary(S.keys.encKey, S.lib, S.backup.version + 1);
      if (blob.length > 690_000) { S.error = 'Your library has grown too large for the backup to hold. Download a copy, then delete older items.'; return; }
      try {
        const r = await api.put('/api/library', { version: S.backup.version, blob }, { headers: bearer() });
        S.backup.version = r.version; S.dirty = false;
        await persist();
        return;
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          const theirs = await tryDecrypt(e.extra.blob, e.extra.version);
          if (!theirs) { S.error = 'The backup on the server couldn’t be read with this key. Nothing was overwritten.'; return; }
          S.lib = mergeLibraries(S.lib, theirs); S.backup.version = e.extra.version; await persist(); emit();
          continue;
        }
        throw e;
      }
    }
    S.error = 'Backup is busy. It will try again.';
  } catch (e) {
    S.error = e.message || 'Backup failed. It will try again.';
  } finally { S.syncing = false; emit(); }
}

async function pull() {
  if (!S.keys) return;
  try {
    const r = await api.get('/api/library', { headers: bearer() });
    const theirs = await tryDecrypt(r.blob, r.version);
    if (!theirs) { S.error = 'The backup on the server couldn’t be read with this key.'; emit(); return; }
    const merged = mergeLibraries(S.lib, theirs);
    S.lib = merged; S.backup.version = r.version; await persist(); emit();
    if (JSON.stringify(merged) !== JSON.stringify(theirs)) scheduleSync();
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) { S.backup = { on: false, version: 0 }; await persist(); emit(); }
  }
}

/** Only call this after the person has confirmed they've saved the recovery key. */
export async function enableBackup() {
  await ensureIdentity();
  S.backup = { on: true, version: 0 };
  try {
    // No probe request: PUT at version 0 either creates the backup or answers 409 with the existing one, which sync() merges.
    await persist();
    await sync();
    if (S.error) throw new Error(S.error);
  } catch (e) {
    S.backup = { on: false, version: 0 }; await persist(); emit();
    throw e;
  }
  emit();
}

export async function disableBackup() {
  if (S.keys && S.backup.on) { try { await api.del('/api/library', { headers: bearer() }); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) throw e; } }
  S.backup = { on: false, version: 0 };
  await persist(); emit();
}

/** Restore on a new device from a recovery key. Merges into whatever is already here. */
export async function restore(keyText) {
  const secret = await decodeRecoveryKey(keyText);
  const keys = await deriveKeys(secret);
  let r;
  try { r = await api.get('/api/library', { headers: { authorization: `Bearer ${keys.authToken}` } }); }
  catch (e) { if (e instanceof ApiError && e.status === 404) throw new Error('No backup was found for that key. If you never turned on backup, there’s nothing to restore.'); throw e; }
  let theirs;
  try { theirs = await decryptLibrary(keys.encKey, r.blob, r.version); } catch { throw new Error('That backup couldn’t be decrypted. Double-check the key.'); }
  const local = S.lib;
  S.secret = secret; S.keys = keys; await kvSet('secret', secret);
  S.lib = mergeLibraries(theirs, local);
  S.backup = { on: true, version: r.version };
  await persist(); emit();
  if (JSON.stringify(S.lib) !== JSON.stringify(theirs)) scheduleSync();
}

export async function exportJson() {
  const data = { app: 'Dear Stranger', exportedAt: new Date().toISOString(), note: 'Private. Contains tokens that let you delete your own letters. Keep it safe.', library: S.lib };
  return new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
}

/** Erase everything on this device (and the encrypted backup, if there is one). Published letters stay public. */
export async function wipe() {
  if (S.backup.on && S.keys) { try { await api.del('/api/library', { headers: bearer() }); } catch { /* best effort */ } }
  clearTimeout(S.timer);
  S.secret = null; S.keys = null; S.lib = emptyLibrary(); S.backup = { on: false, version: 0 };
  await kvClear(); emit();
}

export function counts() {
  return {
    written: live(S.lib.written).filter((x) => !x.pending).length,
    saved: live(S.lib.saved).length,
    responses: live(S.lib.responses).length,
    drafts: live(S.lib.drafts).length,
    private: live(S.lib.notes).length,
  };
}
