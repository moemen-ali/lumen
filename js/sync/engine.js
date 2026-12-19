// ui/js/sync/engine.js: runs sync cycles between the local data and library.json on Drive.
// Shared by the laptop and phone apps. Local-first: reading and editing never wait for it.
//
// One cycle: look at library.json's version; download it only if it changed since the last cycle;
// merge it into the local data; if Drive is missing something, check the version again (Drive has no
// conditional writes) and either write, or start over when another device wrote in between.

import { syncData } from './library.js';
import { emptyLibrary } from './merge.js';

const MAX_TRIES = 4;

export function createSync({
  drive, getData, onApplied = () => {}, now = Date.now, setStatus = () => {},
  setTimer = setTimeout, clearTimer = clearTimeout, debounce = 4000, every = 180000,
}) {
  let lastVersion = null;   // version of library.json after our last read or write
  let lastRemote = null;    // its content, so an unchanged file isn't downloaded again
  let current = null;       // the running cycle(s)
  let again = false;
  let halted = false;       // library.json is unreadable: never touch it this session
  let debounceTimer = 0, everyTimer = 0, running = false;
  let status = 'idle';

  const set = (s, detail) => { status = s; setStatus(s, detail); };

  async function cycle() {
    for (let i = 0; i < MAX_TRIES; i++) {
      const info = await drive.libraryInfo();
      const version = info ? info.version : null;
      let remote;
      if (!info) remote = emptyLibrary();
      else if (version === lastVersion && lastRemote) remote = lastRemote;
      else remote = await drive.readLibrary(info.id);

      const data = getData();
      const before = JSON.stringify(data.docs);
      const { merged, changedRemote } = syncData(data, remote, now());
      if (JSON.stringify(data.docs) !== before) onApplied();

      if (!changedRemote) { lastVersion = version; lastRemote = remote; return; }
      const check = await drive.libraryInfo();
      if ((check ? check.version : null) !== version) continue; // another device wrote: merge again
      const written = await drive.writeLibrary(merged, info ? info.id : null);
      lastVersion = written.version;
      lastRemote = merged;
      return;
    }
    throw Object.assign(new Error('The library kept changing; will try again'), { kind: 'http' });
  }

  async function guarded() {
    set('syncing');
    try {
      await cycle();
      set('synced');
    } catch (e) {
      if (e && e.kind === 'corrupt') { halted = true; set('error', e.message); }
      else if (e && e.kind === 'auth') set('reconnect');
      else set('offline');
    }
  }

  function run() {
    if (halted) return Promise.resolve();
    if (current) { again = true; return current; }
    current = (async () => {
      do { again = false; await guarded(); } while (again && !halted);
      current = null;
    })();
    return current;
  }

  function schedule() {
    if (halted) return;
    if (debounceTimer) clearTimer(debounceTimer);
    debounceTimer = setTimer(() => { debounceTimer = 0; run(); }, debounce);
  }

  function tick() {
    everyTimer = setTimer(() => { if (running) { run(); tick(); } }, every);
  }

  function start() {
    if (running) return run();
    running = true;
    tick();
    return run();
  }

  function stop() {
    running = false;
    if (debounceTimer) clearTimer(debounceTimer);
    if (everyTimer) clearTimer(everyTimer);
    debounceTimer = everyTimer = 0;
  }

  return { run, schedule, start, stop, get status() { return status; } };
}
