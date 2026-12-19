// ui/js/sync/merge.js: merges two copies of the shared library (library.json).
// Pure. The merge is commutative, associative and idempotent: every value is chosen by
// a total order (newer time first, then the greater JSON text), so devices agree
// whichever order they sync in.

export const TOMBSTONE_MS = 90 * 24 * 3600 * 1000;

const SCALARS = ['name', 'lastPage', 'zoom', 'file'];
const ITEMS = ['bookmarks', 'highlights'];

export const emptyLibrary = () => ({ v: 1, docs: {} });

export const isInLibrary = doc =>
  doc.added != null && (doc.removed == null || doc.removed < doc.added);

const clone = x => (x == null ? null : structuredClone(x));
const itemTime = it => it.updatedAt ?? it.created ?? 0;
const fieldTime = f => f.at ?? 0;

/** The winner of two versions: newer time, else the greater JSON text. Missing loses. */
function pick(x, y, time) {
  if (x == null) return clone(y);
  if (y == null) return clone(x);
  const tx = time(x), ty = time(y);
  if (tx !== ty) return clone(tx > ty ? x : y);
  return clone(JSON.stringify(x) >= JSON.stringify(y) ? x : y);
}

const larger = (x, y) => (x == null ? y ?? null : y == null ? x : Math.max(x, y));

function mergeItems(x = {}, y = {}) {
  const out = {};
  for (const id of new Set([...Object.keys(x), ...Object.keys(y)])) out[id] = pick(x[id], y[id], itemTime);
  return out;
}

function mergeDoc(x = {}, y = {}) {
  const out = {};
  for (const k of SCALARS) out[k] = pick(x[k], y[k], fieldTime);
  out.added = larger(x.added, y.added);
  out.removed = larger(x.removed, y.removed);
  for (const k of ITEMS) out[k] = mergeItems(x[k], y[k]);
  return out;
}

/** A new library holding both sides' changes. Never mutates its inputs. */
export function mergeLibrary(a, b) {
  const da = (a && a.docs) || {}, db = (b && b.docs) || {};
  const docs = {};
  for (const fp of new Set([...Object.keys(da), ...Object.keys(db)])) docs[fp] = mergeDoc(da[fp], db[fp]);
  return { v: 1, docs };
}

/** A copy of the library without tombstones older than TOMBSTONE_MS. */
export function pruneTombstones(lib, now) {
  const out = clone(lib);
  for (const d of Object.values(out.docs)) {
    for (const k of ITEMS) {
      for (const [id, it] of Object.entries(d[k] || {})) {
        if (it.deleted && itemTime(it) < now - TOMBSTONE_MS) delete d[k][id];
      }
    }
  }
  return out;
}
