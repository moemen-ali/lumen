// ui/js/store.js: the reader's saved data (settings, recent files, bookmarks, highlights).
// Pure: no DOM, no host calls. Persists by calling `save(jsonString)`, batched.

export const MAX_DOCS = 200;

const defaultSettings = () => ({ theme: 'dark', sidebar: true, sidebarWidth: 240, sidebarTab: 'contents' });
const emptyData = () => ({ v: 1, settings: defaultSettings(), docs: {} });
const uid = prefix => prefix + Math.random().toString(36).slice(2, 10);

export function createStore({ save, now = Date.now, delay = 1000, setTimer = setTimeout, clearTimer = clearTimeout, isOpen = () => false }) {
  let data = emptyData();
  let timer = null;
  let dirty = false;

  function changed() {
    dirty = true;
    if (timer) return;
    timer = setTimer(() => { timer = null; flush(); }, delay);
  }

  /** Writes pending changes now. Returns true if a save was sent. */
  function flush() {
    if (timer) { clearTimer(timer); timer = null; }
    if (!dirty) return false;
    dirty = false;
    save(JSON.stringify(data));
    return true;
  }

  function load(json) {
    data = emptyData();
    if (json == null || json === '') return { ok: true };
    let parsed;
    try { parsed = JSON.parse(json); } catch (e) { return { ok: false, reason: e.message }; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
        || !parsed.docs || typeof parsed.docs !== 'object' || Array.isArray(parsed.docs)) {
      return { ok: false, reason: 'unexpected file layout' };
    }
    const docs = {};
    for (const [fp, d] of Object.entries(parsed.docs)) {
      if (!d || typeof d !== 'object') continue;
      docs[fp] = {
        ...d,
        lastPage: d.lastPage || 1,
        lastOpened: d.lastOpened || 0,
        bookmarks: Array.isArray(d.bookmarks) ? d.bookmarks : [],
        highlights: Array.isArray(d.highlights) ? d.highlights : [],
      };
    }
    data = { ...parsed, v: parsed.v || 1, settings: { ...defaultSettings(), ...(parsed.settings || {}) }, docs };
    return { ok: true };
  }

  function prune(keep) {
    const entries = Object.entries(data.docs);
    let extra = entries.length - MAX_DOCS;
    if (extra <= 0) return;
    const removable = entries
      .filter(([fp, d]) => fp !== keep && !isOpen(fp) && !inLibrary(d) && !d.bookmarks.length && !d.highlights.length)
      .sort((a, b) => a[1].lastOpened - b[1].lastOpened);
    for (const [fp] of removable) {
      if (extra-- <= 0) break;
      delete data.docs[fp];
    }
  }

  const get = fp => data.docs[fp] || null;

  // Change times for sync. A stamp always beats the value it replaces, even when this
  // device's clock is behind the stored time. `at` and `gone` are created only when
  // needed, so records that are never touched stay exactly as loaded.
  const stamp = prev => Math.max(now(), (prev ?? 0) + 1);
  function stampField(d, key) {
    if (!d.at) d.at = {};
    d.at[key] = stamp(d.at[key]);
  }
  function markGone(d, id) {
    if (!d.gone) d.gone = {};
    d.gone[id] = stamp(d.gone[id]);
  }
  const inLibrary = d => !!d.lib && d.lib.added != null && (d.lib.removed == null || d.lib.removed < d.lib.added);

  function docFor(fp, { path, name }) {
    let d = data.docs[fp];
    if (!d) {
      d = data.docs[fp] = { path, name, lastPage: 1, zoom: 'page-width', lastOpened: now(), bookmarks: [], highlights: [] };
      stampField(d, 'name');
    } else {
      if (d.name !== name) stampField(d, 'name');
      Object.assign(d, { path, name, lastOpened: now() });
    }
    prune(fp);
    changed();
    return d;
  }

  function touch(fp, { page, zoom }) {
    const d = get(fp);
    if (!d) return;
    let any = false;
    if (page !== undefined && d.lastPage !== page) { d.lastPage = page; stampField(d, 'lastPage'); any = true; }
    if (zoom !== undefined && d.zoom !== zoom) { d.zoom = zoom; stampField(d, 'zoom'); any = true; }
    if (any) changed();
  }

  function setSetting(key, value) {
    if (data.settings[key] === value) return;
    data.settings[key] = value;
    changed();
  }

  const bookmarkAt = (fp, page) => get(fp)?.bookmarks.find(b => b.page === page) || null;

  function addBookmark(fp, page, label) {
    const created = now();
    const b = { id: uid('b'), page, label, created, updatedAt: created };
    get(fp).bookmarks.push(b);
    changed();
    return b;
  }

  function renameBookmark(fp, id, label) {
    const b = get(fp)?.bookmarks.find(x => x.id === id);
    if (b && b.label !== label) { b.label = label; b.updatedAt = stamp(b.updatedAt ?? b.created); changed(); }
  }

  function removeBookmark(fp, id) {
    const d = get(fp);
    if (!d) return;
    if (d.bookmarks.some(b => b.id === id)) markGone(d, id);
    d.bookmarks = d.bookmarks.filter(b => b.id !== id);
    changed();
  }

  function addHighlight(fp, { page, color, rects, text }) {
    const created = now();
    const h = { id: uid('h'), page, color, rects, text, note: '', created, updatedAt: created };
    get(fp).highlights.push(h);
    changed();
    return h;
  }

  function updateHighlight(fp, id, patch) {
    const h = get(fp)?.highlights.find(x => x.id === id);
    if (!h) return;
    if (patch.color !== undefined) h.color = patch.color;
    if (patch.note !== undefined) h.note = patch.note;
    if (patch.color !== undefined || patch.note !== undefined) h.updatedAt = stamp(h.updatedAt ?? h.created);
    changed();
  }

  function removeHighlight(fp, id) {
    const d = get(fp);
    if (!d) return;
    if (d.highlights.some(h => h.id === id)) markGone(d, id);
    d.highlights = d.highlights.filter(h => h.id !== id);
    changed();
  }

  function removeDoc(fp) {
    if (!data.docs[fp]) return;
    delete data.docs[fp];
    changed();
  }

  // Library membership (Lumen Sync). `lib` exists once a book has been in the library.
  function addToLibrary(fp) {
    const d = get(fp);
    if (!d) return;
    const prev = d.lib || { added: null, removed: null, file: null };
    d.lib = { ...prev, added: stamp(Math.max(prev.added ?? 0, prev.removed ?? 0)) };
    changed();
  }

  function setFile(fp, file) {
    const d = get(fp);
    if (!d || !d.lib) return;
    d.lib = { ...d.lib, file };
    changed();
  }

  function removeFromLibrary(fp) {
    const d = get(fp);
    if (!d || !d.lib) return;
    d.lib = { ...d.lib, removed: stamp(Math.max(d.lib.added ?? 0, d.lib.removed ?? 0)) };
    changed();
  }

  const isInLib = fp => { const d = get(fp); return !!d && inLibrary(d); };

  function recent(limit = 20) {
    return Object.entries(data.docs)
      .map(([fingerprint, d]) => ({ fingerprint, ...d }))
      .sort((a, b) => b.lastOpened - a.lastOpened)
      .slice(0, limit);
  }

  return {
    load, flush, get, docFor, touch, setSetting,
    bookmarkAt, addBookmark, renameBookmark, removeBookmark,
    addHighlight, updateHighlight, removeHighlight,
    removeDoc, recent,
    addToLibrary, setFile, removeFromLibrary, inLibrary: isInLib,
    data: () => data,
    dataChanged: changed,
    get settings() { return data.settings; },
  };
}
