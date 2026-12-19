// ui/js/sync/library.js: converts between the local store's data (data.json on the
// laptop) and the shared library (library.json on Drive). Pure, no I/O.
//
// Only docs that have joined the library (`lib`) are shared. `path`, `lastOpened` and
// the settings never leave the device. Missing times read as "older than anything".

import { mergeLibrary, isInLibrary, emptyLibrary, pruneTombstones } from './merge.js';

const SCALARS = ['name', 'lastPage', 'zoom'];
const ITEMS = ['bookmarks', 'highlights'];

function itemsToMap(list, gone, prefix) {
  const out = {};
  for (const it of list || []) {
    const { id, ...rest } = it;
    out[id] = structuredClone(rest);
  }
  for (const [id, t] of Object.entries(gone || {})) {
    if (id[0] === prefix && !(id in out)) out[id] = { deleted: true, updatedAt: t };
  }
  return out;
}

/** The shared library made from the local data: only docs that are in `lib`. */
export function toLibrary(data) {
  const docs = {};
  for (const [fp, d] of Object.entries((data && data.docs) || {})) {
    if (!d || !d.lib) continue;
    const at = d.at || {};
    const doc = {};
    for (const k of SCALARS) doc[k] = { value: d[k], at: at[k] ?? 0 };
    doc.file = d.lib.file ? structuredClone(d.lib.file) : null;
    doc.added = d.lib.added ?? null;
    doc.removed = d.lib.removed ?? null;
    doc.bookmarks = itemsToMap(d.bookmarks, d.gone, 'b');
    doc.highlights = itemsToMap(d.highlights, d.gone, 'h');
    docs[fp] = doc;
  }
  return { v: 1, docs };
}

const byCreated = (a, b) => (a.created ?? 0) - (b.created ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Live items as a local array (oldest first) and tombstones as deletion times. */
function mapToItems(map, gone) {
  const list = [];
  for (const [id, it] of Object.entries(map || {})) {
    if (it.deleted) gone[id] = it.updatedAt;
    else list.push({ id, ...structuredClone(it) });
  }
  return list.sort(byCreated);
}

/** Makes `data.docs` reflect the library. Mutates `data`. */
export function applyLibrary(data, lib) {
  if (!data.docs) data.docs = {};
  for (const [fp, ld] of Object.entries((lib && lib.docs) || {})) {
    const local = data.docs[fp];
    if (!isInLibrary(ld)) {
      // Removed from the library on some device: drop the book and its data here too.
      if (local && local.lib) delete data.docs[fp];
      continue;
    }
    const d = local || (data.docs[fp] = {
      path: null, name: null, lastPage: 1, zoom: 'page-width', lastOpened: 0, bookmarks: [], highlights: [],
    });
    const at = {};
    for (const k of SCALARS) {
      if (!ld[k]) continue;
      if (ld[k].value != null) d[k] = ld[k].value;
      if (ld[k].at) at[k] = ld[k].at;
    }
    if (d.at || Object.keys(at).length) d.at = at;
    const gone = {};
    for (const k of ITEMS) d[k] = mapToItems(ld[k], gone);
    if (d.gone || Object.keys(gone).length) d.gone = gone;
    d.lib = { added: ld.added ?? null, removed: ld.removed ?? null, file: ld.file ? structuredClone(ld.file) : null };
  }
}

/**
 * The local half of a sync cycle: merge, apply locally, and say whether Drive needs the result.
 * With `now`, deletion records older than 90 days are dropped from both sides.
 */
export function syncData(data, remote, now) {
  const base = remote || emptyLibrary();
  let merged = mergeLibrary(toLibrary(data), base);
  if (now != null) merged = pruneTombstones(merged, now);
  applyLibrary(data, merged);
  return { merged, changedRemote: JSON.stringify(merged) !== JSON.stringify(base) };
}
