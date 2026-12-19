// ui/js/sync/drive.js: the few Google Drive v3 calls Lumen Sync needs. Shared by the laptop and phone apps.
// Pure apart from the injected `fetch` and `getToken`. With the drive.file scope, only files this app
// created are visible, so names alone find them.
//
// Errors carry `kind`: 'offline' (no network), 'auth' (sign-in expired or revoked), 'http', 'corrupt'.

const API = 'https://www.googleapis.com/drive/v3';
const UP = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';

const quote = s => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
const failure = (kind, message, extra) => Object.assign(new Error(message), { kind }, extra);

export function createDrive({ getToken, fetch = globalThis.fetch.bind(globalThis) }) {
  let folders = null;

  async function call(url, { method = 'GET', headers = {}, body } = {}) {
    const token = await getToken();
    let res;
    try {
      res = await fetch(url, { method, headers: { ...headers, authorization: 'Bearer ' + token }, body });
    } catch (e) {
      throw failure('offline', 'No connection to Google Drive');
    }
    if (res.ok) return res;
    let message = `Google Drive error ${res.status}`;
    try { const j = await res.json(); if (j && j.error && j.error.message) message = j.error.message; } catch (e) { /* not JSON */ }
    if (res.status === 401) throw failure('auth', message, { status: 401 });
    throw failure('http', message, { status: res.status });
  }
  const json = async (url, init) => (await call(url, init)).json();
  const sendJson = (method, url, data) => json(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });

  async function find(q, fields = 'id') {
    const url = `${API}/files?q=${encodeURIComponent(q + ' and trashed=false')}&fields=${encodeURIComponent(`files(${fields})`)}&orderBy=createdTime&spaces=drive&pageSize=10`;
    return (await json(url)).files || [];
  }

  async function folder(name, parent) {
    const q = `name=${quote(name)} and mimeType=${quote(FOLDER)}` + (parent ? ` and ${quote(parent)} in parents` : '');
    const found = await find(q);
    if (found.length) return found[0].id;
    const meta = { name, mimeType: FOLDER };
    if (parent) meta.parents = [parent];
    return (await sendJson('POST', `${API}/files?fields=id`, meta)).id;
  }

  async function ensureFolders() {
    if (folders) return folders;
    const lumenId = await folder('Lumen');
    const booksId = await folder('books', lumenId);
    folders = { lumenId, booksId };
    return folders;
  }

  async function libraryInfo() {
    const { lumenId } = await ensureFolders();
    const files = await find(`name='library.json' and ${quote(lumenId)} in parents`, 'id,version');
    return files.length ? { id: files[0].id, version: Number(files[0].version) } : null;
  }

  async function readLibrary(id) {
    const text = await (await call(`${API}/files/${id}?alt=media`)).text();
    let lib;
    try { lib = JSON.parse(text); } catch (e) { lib = null; }
    if (!lib || typeof lib !== 'object' || Array.isArray(lib) || !lib.docs || typeof lib.docs !== 'object' || Array.isArray(lib.docs)) {
      throw failure('corrupt', 'library.json on Drive could not be read');
    }
    return lib;
  }

  async function writeLibrary(lib, id) {
    const text = JSON.stringify(lib);
    let r;
    if (id) {
      r = await json(`${UP}/files/${id}?uploadType=media&fields=id,version`,
        { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: text });
    } else {
      const { lumenId } = await ensureFolders();
      const boundary = 'lumen' + Math.random().toString(36).slice(2);
      const meta = JSON.stringify({ name: 'library.json', parents: [lumenId], mimeType: 'application/json' });
      const body = `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
        `--${boundary}\r\ncontent-type: application/json\r\n\r\n${text}\r\n--${boundary}--`;
      r = await json(`${UP}/files?uploadType=multipart&fields=id,version`,
        { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body });
    }
    return { id: r.id, version: Number(r.version) };
  }

  async function uploadBook(blob, { name, fp }) {
    const { booksId } = await ensureFolders();
    const meta = { name, mimeType: 'application/pdf', parents: [booksId], appProperties: { lumenFp: fp } };
    const start = await call(`${UP}/files?uploadType=resumable&fields=id,size`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'application/pdf' },
      body: JSON.stringify(meta),
    });
    const session = start.headers.get('location');
    if (!session) throw failure('http', 'Google Drive did not start the upload');
    let res;
    try { res = await fetch(session, { method: 'PUT', headers: { 'content-type': 'application/pdf' }, body: blob }); }
    catch (e) { throw failure('offline', 'No connection to Google Drive'); }
    if (!res.ok) throw failure(res.status === 401 ? 'auth' : 'http', `Upload failed (${res.status})`, { status: res.status });
    const r = await res.json();
    return { id: r.id, size: Number(r.size) };
  }

  async function findBook(fp) {
    const files = await find(`appProperties has { key='lumenFp' and value=${quote(fp)} }`, 'id,size');
    return files.length ? { id: files[0].id, size: Number(files[0].size) } : null;
  }

  const downloadUrl = id => `${API}/files/${id}?alt=media`;
  const download = async id => (await call(downloadUrl(id))).blob();
  const trash = id => sendJson('PATCH', `${API}/files/${id}`, { trashed: true });

  return { ensureFolders, libraryInfo, readLibrary, writeLibrary, uploadBook, findBook, downloadUrl, download, trash };
}
