// Pure data model for the private library + merge logic (no DOM, no network, no storage).
// Shared by the browser and by tests. Every collection is a last-writer-wins set so two
// devices can sync without a server that understands the contents.

export const emptyLibrary = () => ({ v: 1, written: {}, saved: {}, responses: {}, drafts: {}, notes: {} });

// Each entry: { ...fields, at: <ms when last changed>, del?: true }. Deleting keeps a tombstone
// so a removal on one device is not undone by merging with an older copy from another.
export function mergeMaps(a = {}, b = {}) {
  const out = { ...a };
  for (const [id, eb] of Object.entries(b)) {
    const ea = out[id];
    if (!ea || (eb.at ?? 0) > (ea.at ?? 0)) out[id] = eb;
  }
  return out;
}

export function mergeLibraries(a, b) {
  return {
    v: 1,
    written: mergeMaps(a.written, b.written),
    saved: mergeMaps(a.saved, b.saved),
    responses: mergeMaps(a.responses, b.responses),
    drafts: mergeMaps(a.drafts, b.drafts),
    notes: mergeMaps(a.notes, b.notes),
  };
}

export const live = (map) => Object.entries(map || {}).filter(([, e]) => !e.del).map(([id, e]) => ({ id, ...e }));

export function put(lib, kind, id, fields, at = Date.now()) {
  lib[kind][id] = { ...fields, at };
  return lib;
}
export function tombstone(lib, kind, id, at = Date.now()) {
  lib[kind][id] = { del: true, at };
  return lib;
}
