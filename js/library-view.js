// phone/js/library-view.js: the Library screen. Books in the library, newest read first, with the page,
// a progress bar, and whether the book is on this phone or still in the cloud.
import { esc, mb } from './ui.js';

const $ = id => document.getElementById(id);

export function createLibraryView({ store, downloaded, onOpen, onMore }) {
  const list = $('books');

  function items() {
    return store.recent(100000)
      .filter(d => store.inLibrary(d.fingerprint))
      .sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0) || ((b.lib && b.lib.added) || 0) - ((a.lib && a.lib.added) || 0));
  }

  async function render() {
    const docs = items();
    const local = new Set(await downloaded());
    $('empty-lib').hidden = docs.length > 0;
    list.innerHTML = '';
    for (const d of docs) {
      const li = document.createElement('li');
      const pct = d.pages ? Math.min(100, Math.round((d.lastPage || 1) / d.pages * 100)) : 0;
      const where = local.has(d.fingerprint)
        ? '<span class="on-phone">On phone</span>'
        : `<span class="cloud">☁ ${d.lib && d.lib.file ? mb(d.lib.file.size || 0) : 'Uploading on the other device…'}</span>`;
      li.innerHTML = `<button class="book">
          <span class="cover" aria-hidden="true">${esc((d.name || '?').replace(/\.pdf$/i, '').slice(0, 1).toUpperCase())}</span>
          <span class="info"><span class="name">${esc((d.name || 'Untitled').replace(/\.pdf$/i, ''))}</span>
            <span class="meta">${d.pages ? `Page ${d.lastPage || 1} of ${d.pages}` : `Page ${d.lastPage || 1}`} · ${where}</span>
            <span class="bar"><i style="width:${pct}%"></i></span></span>
        </button><button class="more" aria-label="More for this book">⋯</button>`;
      li.querySelector('.book').onclick = () => onOpen(d);
      li.querySelector('.more').onclick = () => onMore(d, local.has(d.fingerprint));
      list.append(li);
    }
  }

  return { render };
}
