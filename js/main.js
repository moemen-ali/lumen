// phone/js/main.js: starts the phone app. Welcome (first open) → sign-in → Library ⇄ reader.
// Data lives in IndexedDB through the same store as the laptop; sync runs in the background.
import { createStore } from './store.js';
import { createDrive } from './sync/drive.js';
import { createSync } from './sync/engine.js';
import { kv, books, persist } from './db.js';
import * as auth from './auth.js';
import { show, toast, actionSheet, openSheet, closeSheet, esc } from './ui.js';
import { createLibraryView } from './library-view.js';
import { createReader } from './reader.js';

const $ = id => document.getElementById(id);

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// ---------- data
let signedIn = false;
const store = createStore({
  save: json => {
    kv.set('data', json).catch(e => toast(`Couldn't save on this phone: ${e.message}`));
    if (signedIn) engine.schedule();
  },
  delay: 500,
  isOpen: fp => reader.openFp === fp,
});

const raw = await kv.get('data');
const loaded = store.load(raw ?? null);
if (!loaded.ok) {
  await kv.set('data.bad', raw);
  store.load(null);
  toast("This phone's saved data couldn't be read and was set aside. Your library will come back from Drive.", 6000);
}
if (!store.settings.phone) {
  store.setSetting('theme', 'auto'); // follow iOS until a theme is picked in the app
  store.setSetting('phone', true);
}

const media = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = store.settings.theme;
  const dark = t === 'dark' || (t === 'auto' && media.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').content = dark ? '#16181b' : '#ffffff';
}
media.addEventListener('change', applyTheme);
applyTheme();

// ---------- sync
const STATUS = { idle: '', syncing: 'Syncing…', synced: 'Synced', offline: 'Offline · changes will sync later', reconnect: 'Sign in again', error: 'Sync stopped' };
const drive = createDrive({ getToken: auth.getToken });
const engine = createSync({
  drive,
  getData: () => store.data(),
  onApplied: () => { store.dataChanged(); afterRemoteChange(); },
  setStatus: (s, detail) => {
    if (s === 'reconnect') auth.forgetAccessToken();
    setStatus(s, s === 'error' ? `Sync stopped: ${detail}` : STATUS[s]);
    if (s === 'synced') uploadPending();
  },
});

function setStatus(state, text) {
  const el = $('sync-status');
  el.dataset.state = state;
  el.textContent = text || '';
}
$('sync-status').onclick = () => {
  if ($('sync-status').dataset.state === 'reconnect') auth.signIn();
  else if (signedIn) engine.run();
};

async function afterRemoteChange() {
  // Books removed from the library elsewhere: their records are gone; free their bytes too.
  const keep = new Set(Object.keys(store.data().docs));
  for (const fp of await books.keys()) if (!keep.has(fp)) await books.del(fp);
  if (reader.openFp && !store.get(reader.openFp)) { toast('This book was removed from your library on another device.'); reader.close(); return; }
  if (reader.openFp) reader.refresh();
  else libraryView.render();
}

let uploading = false;
async function uploadPending() {
  if (uploading) return;
  uploading = true;
  let any = false;
  try {
    for (const [fp, d] of Object.entries(store.data().docs)) {
      if (!store.inLibrary(fp) || (d.lib && d.lib.file)) continue;
      const blob = await books.get(fp);
      if (!blob) continue;
      setStatus('syncing', `Uploading ${d.name}…`);
      try {
        const file = (await drive.findBook(fp)) || (await drive.uploadBook(blob, { name: d.name, fp }));
        store.setFile(fp, { id: file.id, size: file.size, at: Date.now() });
        any = true;
      } catch (e) {
        if (e.kind === 'offline' || e.kind === 'auth') break;
        toast(`Couldn't upload ${d.name}: ${e.message}`);
      }
    }
  } finally { uploading = false; }
  if (any) engine.run();
  else setStatus(engine.status, STATUS[engine.status]);
}

document.addEventListener('visibilitychange', () => {
  if (!signedIn) return;
  if (document.visibilityState === 'hidden') { store.flush(); engine.run(); }
  else engine.run();
});
window.addEventListener('pagehide', () => store.flush());

// ---------- screens
const reader = createReader({
  store,
  onClose: () => { show('library'); libraryView.render(); },
});

const libraryView = createLibraryView({
  store,
  downloaded: () => books.keys(),
  onOpen: openBook,
  onMore: async (d, onPhone) => {
    const actions = [];
    if (onPhone) actions.push({ label: 'Remove download', value: 'undownload' });
    actions.push({ label: 'Remove from library', value: 'remove', danger: true });
    const a = await actionSheet((d.name || '').replace(/\.pdf$/i, ''), actions);
    if (a === 'undownload') {
      await books.del(d.fingerprint);
      toast('Download removed. The book stays in your library.');
      libraryView.render();
    } else if (a === 'remove') {
      const sure = await actionSheet('Remove from library on all your devices? Pages, bookmarks and highlights go too. A copy on your laptop\'s disk stays.',
        [{ label: 'Remove from library', value: true, danger: true }, { label: 'Cancel', value: false }]);
      if (!sure) return;
      const file = d.lib && d.lib.file;
      store.removeFromLibrary(d.fingerprint);
      await books.del(d.fingerprint);
      if (file) drive.trash(file.id).catch(() => {});
      engine.run();
      libraryView.render();
    }
  },
});

async function openBook(d) {
  let blob = await books.get(d.fingerprint);
  if (!blob) {
    const file = d.lib && d.lib.file;
    if (!file) { toast('This book is still uploading from your laptop. Try again in a minute.'); return; }
    if (!navigator.onLine) { toast("You're offline, and this book isn't on your phone yet."); return; }
    toast(`Downloading ${d.name}…`, 60000);
    try {
      blob = await drive.download(file.id);
      await books.put(d.fingerprint, blob); // stored only once the whole file has arrived
      toast('Downloaded', 1500);
    } catch (e) {
      toast(e.kind === 'auth' ? 'Sign in again to download books.' : `Couldn't download ${d.name}: ${e.message}`);
      return;
    }
  }
  show('reader');
  reader.open(d, blob);
}

$('add-file').onchange = async e => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { toast('Only PDF files can be added.'); return; }
  try {
    const pdfjsLib = globalThis.pdfjsLib;
    const task = pdfjsLib.getDocument({ data: new Uint8Array(await f.arrayBuffer()), isEvalSupported: false });
    const doc = await task.promise;
    const fp = doc.fingerprints[0];
    const pages = doc.numPages;
    await task.destroy();
    await books.put(fp, f);
    const d = store.docFor(fp, { path: null, name: f.name });
    d.pages = pages;
    store.addToLibrary(fp);
    libraryView.render();
    toast(`${f.name} added. Uploading to your Drive…`);
    if (signedIn) engine.run();
  } catch (err) {
    toast(`Couldn't add ${f.name}: ${err.message}`);
  }
};

$('btn-account').onclick = async () => {
  const a = await auth.account();
  openSheet(body => {
    const theme = store.settings.theme;
    body.innerHTML = `<div class="s-head">${a ? esc(a.email) : 'Not signed in'}</div>
      <div class="p-row"><span class="lbl">Theme</span><div class="seg small">${[['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) =>
        `<button data-theme="${k}" aria-selected="${theme === k}">${l}</button>`).join('')}</div></div>
      <button class="s-row" data-a="sync">Sync now</button>
      <button class="s-row danger" data-a="out">Sign out</button>
      <p class="fine">Lumen keeps your books in a “Lumen” folder in your Google Drive. <a href="privacy.html">Privacy</a></p>`;
    body.querySelectorAll('[data-theme]').forEach(b => {
      b.onclick = () => {
        store.setSetting('theme', b.dataset.theme);
        applyTheme();
        body.querySelectorAll('[data-theme]').forEach(x => x.setAttribute('aria-selected', String(x === b)));
      };
    });
    body.querySelector('[data-a="sync"]').onclick = () => { closeSheet(); engine.run(); };
    body.querySelector('[data-a="out"]').onclick = async () => {
      closeSheet();
      await auth.signOut();
      signedIn = false;
      engine.stop();
      show('signin');
      toast('Signed out. Your books stay on this phone.');
    };
  });
};

$('w-go').onclick = async () => { await kv.set('welcomed', true); show('signin'); };
$('signin-go').onclick = () => {
  $('signin-go').disabled = true;
  auth.signIn().catch(e => { $('signin-go').disabled = false; showSigninError(e.message); });
};
function showSigninError(text) {
  const el = $('signin-err');
  el.textContent = text;
  el.hidden = !text;
}

function startLibrary() {
  signedIn = true;
  show('library');
  libraryView.render();
  persist();
  engine.start();
}

// ---------- boot
const back = await auth.handleRedirect();
if (back) await kv.set('welcomed', true);
if (back && back.email) toast(`Signed in as ${back.email}`);
const acct = await auth.account();
if (acct) startLibrary();
else if (back && back.error) { show('signin'); showSigninError(back.error); }
else if (!(await kv.get('welcomed'))) show('welcome');
else show('signin');
