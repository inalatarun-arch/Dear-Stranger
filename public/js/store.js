// Local storage for the secret and the library. IndexedDB when the browser allows it,
// otherwise in memory for this tab only (and we say so).
const DB = 'elsewhere', STORE = 'kv';
let dbp = null;
const mem = new Map();
export let persistent = true;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { persistent = false; resolve(null); };
      req.onblocked = () => { persistent = false; resolve(null); };
    } catch { persistent = false; resolve(null); }
  });
  return dbp;
}
const tx = (db, mode, fn) => new Promise((resolve, reject) => {
  const t = db.transaction(STORE, mode);
  const r = fn(t.objectStore(STORE));
  t.oncomplete = () => resolve(r.result);
  t.onerror = () => reject(t.error);
});

export async function kvGet(key) {
  const db = await open();
  if (!db) return mem.get(key);
  try { return await tx(db, 'readonly', (s) => s.get(key)); } catch { persistent = false; return mem.get(key); }
}
export async function kvSet(key, value) {
  const db = await open();
  if (!db) { mem.set(key, value); return; }
  try { await tx(db, 'readwrite', (s) => s.put(value, key)); } catch { persistent = false; mem.set(key, value); }
}
export async function kvClear() {
  mem.clear();
  const db = await open();
  if (!db) return;
  try { await tx(db, 'readwrite', (s) => s.clear()); } catch { /* ignore */ }
}
