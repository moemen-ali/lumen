// phone/js/db.js: IndexedDB for the phone app. "kv" holds the store's JSON, the sign-in and small flags;
// "books" holds downloaded PDFs (Blobs) keyed by fingerprint.

const dbp = new Promise((resolve, reject) => {
  const r = indexedDB.open('lumen', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('kv');
    r.result.createObjectStore('books');
  };
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

async function tx(store, mode, fn) {
  const db = await dbp;
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage write was cancelled'));
  });
}

export const kv = {
  get: key => tx('kv', 'readonly', s => s.get(key)),
  set: (key, value) => tx('kv', 'readwrite', s => s.put(value, key)),
  del: key => tx('kv', 'readwrite', s => s.delete(key)),
};

export const books = {
  get: fp => tx('books', 'readonly', s => s.get(fp)),
  put: (fp, blob) => tx('books', 'readwrite', s => s.put(blob, fp)),
  del: fp => tx('books', 'readwrite', s => s.delete(fp)),
  keys: () => tx('books', 'readonly', s => s.getAllKeys()),
};

/** Ask iOS not to evict our data under storage pressure (best effort). */
export async function persist() {
  try { if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); }
  catch (e) { /* not supported */ }
}
