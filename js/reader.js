// phone/js/reader.js: reading one book. One page at a time; tap the edges or swipe to turn, tap the middle
// to show or hide the bars, pinch to zoom. ☰ opens Contents / Bookmarks / Notes; selecting text opens the
// highlight panel. Everything is saved through the shared store, so it syncs like the laptop's data.
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';
import { mergeRects, COLORS } from './highlights.js';
import { openSheet, closeSheet, sheetOpen, esc, toast } from './ui.js';

globalThis.pdfjsLib = pdfjsLib; // pdf_viewer.mjs reads it when evaluated
const { EventBus, PDFViewer, PDFLinkService, PDFFindController, ScrollMode } = await import('../vendor/pdfjs/pdf_viewer.mjs');
const VENDOR = new URL('../vendor/pdfjs/', import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = VENDOR + 'pdf.worker.min.mjs';

const $ = id => document.getElementById(id);
const PRESETS = new Set(['page-width', 'page-fit', 'auto', 'page-actual']);
const COLOR_VALUE = { yellow: '#F5D76E', blue: '#7FB8F2', green: '#8FD19E', red: '#F29A9A' };

export function createReader({ store, onClose }) {
  const container = $('viewerContainer');
  const viewerEl = $('viewer');
  const screen = $('reader');
  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus });
  const findController = new PDFFindController({ eventBus, linkService });
  const viewer = new PDFViewer({
    container, viewer: viewerEl, eventBus, linkService, findController,
    removePageBorders: true, annotationEditorMode: pdfjsLib.AnnotationEditorType.DISABLE,
  });
  linkService.setViewer(viewer);

  let pdf = null, task = null, fp = null, outline = [], startPage = null, opening = 0;
  let panel = null; // highlight panel state { page, rects, text, h }

  // ---------- open / close
  async function open(d, blob) {
    const token = ++opening;
    await close(false);
    fp = d.fingerprint;
    $('r-title').textContent = (d.name || '').replace(/\.pdf$/i, '');
    screen.classList.remove('bare');
    $('r-msg').hidden = true;
    const t = task = pdfjsLib.getDocument({
      data: new Uint8Array(await blob.arrayBuffer()),
      isEvalSupported: false,
      cMapUrl: VENDOR + 'cmaps/', cMapPacked: true,
      standardFontDataUrl: VENDOR + 'standard_fonts/', wasmUrl: VENDOR + 'wasm/', iccUrl: VENDOR + 'iccs/',
    });
    t.onPassword = (update, reason) => {
      const pw = prompt(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD ? 'Wrong password. Try again:' : 'This PDF is protected. Password:');
      if (pw == null) t.destroy(); else update(pw);
    };
    try { pdf = await t.promise; }
    catch (e) { if (token === opening) showMsg(`This book can't be opened: ${e && e.message || e}`); return; }
    if (token !== opening) { pdf = null; t.destroy(); return; }

    const doc = store.docFor(fp, { path: null, name: d.name });
    if (doc.pages !== pdf.numPages) { doc.pages = pdf.numPages; store.dataChanged(); }
    startPage = Math.min(Math.max(1, doc.lastPage || 1), pdf.numPages);
    viewer.setDocument(pdf);
    linkService.setDocument(pdf);
    loadOutline(pdf).then(o => { if (token === opening) outline = o; });
  }

  eventBus.on('pagesinit', () => {
    viewer.scrollMode = ScrollMode.PAGE;
    const doc = store.get(fp);
    viewer.currentScaleValue = doc && PRESETS.has(doc.zoom) ? doc.zoom : 'page-width';
    viewer.currentPageNumber = startPage || 1;
    startPage = null;
    updatePage();
  });

  async function close(notify = true) {
    closeSheet();
    hideFind();
    if (pdf) {
      store.flush();
      const t = task;
      pdf = null;
      task = null;
      viewer.setDocument(null);
      linkService.setDocument(null);
      try { await t.destroy(); } catch (e) { /* already gone */ }
    }
    fp = null;
    outline = [];
    if (notify) onClose();
  }

  function showMsg(text) {
    const m = $('r-msg');
    m.innerHTML = '<p></p><button class="btn">Back to Library</button>';
    m.querySelector('p').textContent = text;
    m.querySelector('button').onclick = () => close();
    m.hidden = false;
  }

  // ---------- pages, bookmark, zoom
  const page = () => viewer.currentPageNumber;
  function goTo(n) { if (pdf) viewer.currentPageNumber = Math.min(Math.max(1, n), pdf.numPages); }
  const next = () => goTo(page() + 1);
  const prev = () => goTo(page() - 1);

  function updatePage() {
    if (!pdf) return;
    $('r-page').textContent = `${page()} / ${pdf.numPages}`;
    $('r-bookmark').setAttribute('aria-pressed', String(!!store.bookmarkAt(fp, page())));
  }

  eventBus.on('pagechanging', e => {
    if (!pdf || startPage) return;
    store.touch(fp, { page: e.pageNumber });
    updatePage();
  });
  eventBus.on('scalechanging', e => {
    // Only presets are saved: a pinch-zoomed phone scale would make no sense on the laptop.
    if (pdf && e.presetValue && PRESETS.has(e.presetValue)) store.touch(fp, { zoom: e.presetValue });
  });
  eventBus.on('pagerendered', e => drawHighlights(e.pageNumber));
  eventBus.on('textlayerrendered', e => drawHighlights(e.pageNumber));

  function sectionTitle(n) {
    let t = null;
    for (const o of outline) if (o.page != null && o.page <= n) t = o.title;
    return t;
  }

  $('r-bookmark').onclick = () => {
    if (!pdf) return;
    const b = store.bookmarkAt(fp, page());
    if (b) { store.removeBookmark(fp, b.id); toast('Bookmark removed'); }
    else { store.addBookmark(fp, page(), sectionTitle(page()) || `Page ${page()}`); toast(`Bookmarked page ${page()}`); }
    updatePage();
  };
  $('r-back').onclick = () => close();
  $('r-menu').onclick = () => openContents('contents');

  // ---------- gestures: tap edges / swipe to turn, tap middle for the bars, pinch to zoom
  let touch = null, pinch = null;
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

  container.addEventListener('touchstart', e => {
    if (e.touches.length === 2 && pdf) {
      const r = container.getBoundingClientRect();
      const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left + container.scrollLeft;
      const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top + container.scrollTop;
      pinch = { d: dist(e.touches), scale: viewer.currentScale, ratio: 1 };
      viewerEl.style.transformOrigin = `${cx}px ${cy}px`;
      touch = null;
    } else if (e.touches.length === 1) {
      const t = e.touches[0];
      touch = { x: t.clientX, y: t.clientY, at: Date.now(), moved: false };
    }
  }, { passive: true });

  container.addEventListener('touchmove', e => {
    if (pinch && e.touches.length === 2) {
      e.preventDefault();
      pinch.ratio = Math.min(4 / pinch.scale, Math.max(0.5 / pinch.scale, dist(e.touches) / pinch.d));
      viewerEl.style.transform = `scale(${pinch.ratio})`;
      return;
    }
    if (touch) {
      const t = e.touches[0];
      if (Math.abs(t.clientX - touch.x) > 10 || Math.abs(t.clientY - touch.y) > 10) touch.moved = true;
    }
  }, { passive: false });

  container.addEventListener('touchend', e => {
    if (pinch) {
      if (e.touches.length < 2) {
        viewerEl.style.transform = '';
        const target = pinch.scale * pinch.ratio;
        pinch = null;
        if (Math.abs(target - viewer.currentScale) > 0.01) viewer.currentScale = target;
      }
      return;
    }
    if (!touch) return;
    const t0 = touch;
    touch = null;
    const t = e.changedTouches[0];
    const dx = t.clientX - t0.x, dy = t.clientY - t0.y, dt = Date.now() - t0.at;
    const sel = getSelection();
    if (sel && !sel.isCollapsed) return;
    if (e.target.closest && e.target.closest('a, .annotationLayer section')) return; // links work as links
    if (!t0.moved && dt < 400) { tap(t.clientX, t.clientY); return; }
    const canPanX = container.scrollWidth > container.clientWidth + 2;
    if (!canPanX && Math.abs(dx) > 60 && Math.abs(dy) < 60 && dt < 700) { if (dx < 0) next(); else prev(); }
  });

  function tap(x, y) {
    if (!pdf || sheetOpen()) return;
    const hit = highlightAt(x, y);
    if (hit) { openPanel({ page: hit.page, rects: hit.rects, text: hit.text, h: hit }); return; }
    const w = container.clientWidth;
    if (x < w * 0.25) prev();
    else if (x > w * 0.75) next();
    else screen.classList.toggle('bare');
  }

  // ---------- highlights
  function pageView(n) { return pdf ? viewer.getPageView(n - 1) : null; }

  function drawHighlights(n) {
    const pv = pageView(n);
    if (!pv || !pv.div || !fp) return;
    let layer = pv.div.querySelector('.hl-layer');
    if (!layer) { layer = document.createElement('div'); layer.className = 'hl-layer'; pv.div.append(layer); }
    layer.innerHTML = '';
    const doc = store.get(fp);
    for (const h of (doc ? doc.highlights : []).filter(h => h.page === n)) {
      for (const r of h.rects) {
        const [x1, y1] = pv.viewport.convertToViewportPoint(r[0], r[1]);
        const [x2, y2] = pv.viewport.convertToViewportPoint(r[2], r[3]);
        const box = document.createElement('div');
        Object.assign(box.style, { left: Math.min(x1, x2) + 'px', top: Math.min(y1, y2) + 'px',
          width: Math.abs(x2 - x1) + 'px', height: Math.abs(y2 - y1) + 'px', background: COLOR_VALUE[h.color] || COLOR_VALUE.yellow });
        layer.append(box);
      }
    }
  }

  function highlightAt(x, y) {
    const n = page();
    const pv = pageView(n);
    const doc = store.get(fp);
    if (!pv || !pv.div || !doc) return null;
    const box = pv.div.getBoundingClientRect();
    const [px, py] = pv.viewport.convertToPdfPoint(x - box.left, y - box.top);
    return doc.highlights.find(h => h.page === n &&
      h.rects.some(([x1, y1, x2, y2]) => px >= x1 - 2 && px <= x2 + 2 && py >= y1 - 2 && py <= y2 + 2)) || null;
  }

  function selectionInfo() {
    const sel = getSelection();
    if (!pdf || !sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const start = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const pageDiv = start && start.closest('.page');
    if (!pageDiv || !viewerEl.contains(pageDiv)) return null;
    const n = Number(pageDiv.dataset.pageNumber);
    const pv = pageView(n);
    const box = pageDiv.getBoundingClientRect();
    const rects = [];
    for (const r of range.getClientRects()) {
      const left = Math.max(r.left, box.left), right = Math.min(r.right, box.right);
      const top = Math.max(r.top, box.top), bottom = Math.min(r.bottom, box.bottom);
      if (right - left < 1 || bottom - top < 1) continue;
      const [ax, ay] = pv.viewport.convertToPdfPoint(left - box.left, top - box.top);
      const [bx, by] = pv.viewport.convertToPdfPoint(right - box.left, bottom - box.top);
      rects.push([Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)].map(v => Math.round(v * 10) / 10));
    }
    const merged = mergeRects(rects);
    if (!merged.length) return null;
    return { page: n, rects: merged, text: sel.toString().replace(/\s+/g, ' ').trim().slice(0, 500) };
  }

  let selTimer = 0;
  document.addEventListener('selectionchange', () => {
    clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      if (screen.hidden || !pdf) return;
      const s = selectionInfo();
      if (!s) return;
      if (panel && !panel.h && sheetOpen()) { Object.assign(panel, s); return; } // still adjusting the selection
      openPanel({ ...s, h: null });
    }, 450);
  });

  function openPanel(state) {
    panel = state;
    openSheet(body => {
      body.innerHTML = `<div class="s-head">Highlight<button class="x" aria-label="Close">✕</button></div>
        <div class="p-row"><span class="lbl">Colour</span>${COLORS.map(c =>
          `<button class="sw" data-c="${c}" style="background:${COLOR_VALUE[c]}" aria-label="${c}" aria-pressed="${state.h && state.h.color === c}"></button>`).join('')}</div>
        <div class="p-row note"><textarea rows="2" placeholder="Add a note…" aria-label="Note"></textarea></div>
        <button class="p-row del"${state.h ? '' : ' hidden'}>Remove highlight</button>`;
      const note = body.querySelector('textarea');
      note.value = state.h ? state.h.note || '' : '';
      const ensure = color => {
        if (!panel.h) {
          panel.h = store.addHighlight(fp, { page: panel.page, color, rects: panel.rects, text: panel.text });
          getSelection().removeAllRanges();
          body.querySelector('.del').hidden = false;
        } else if (color && panel.h.color !== color) {
          store.updateHighlight(fp, panel.h.id, { color });
        }
        body.querySelectorAll('.sw').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.c === panel.h.color)));
        drawHighlights(panel.page);
      };
      body.querySelectorAll('.sw').forEach(b => { b.onclick = () => ensure(b.dataset.c); });
      let noteTimer = 0;
      note.oninput = () => {
        clearTimeout(noteTimer);
        noteTimer = setTimeout(() => {
          if (!panel.h && !note.value.trim()) return;
          ensure(panel.h ? null : 'yellow');
          store.updateHighlight(fp, panel.h.id, { note: note.value });
        }, 400);
      };
      body.querySelector('.del').onclick = () => {
        if (panel.h) store.removeHighlight(fp, panel.h.id);
        const p = panel.page;
        closeSheet();
        drawHighlights(p);
      };
      body.querySelector('.x').onclick = closeSheet;
    }, { close: () => { if (panel && !panel.h) getSelection().removeAllRanges(); panel = null; } });
  }

  // ---------- ☰: Contents, Bookmarks, Notes
  async function loadOutline(doc) {
    const out = [];
    let items;
    try { items = await doc.getOutline(); } catch (e) { items = null; }
    async function walk(list, depth) {
      for (const it of list || []) {
        let n = null;
        try {
          const dest = typeof it.dest === 'string' ? await doc.getDestination(it.dest) : it.dest;
          if (Array.isArray(dest)) n = typeof dest[0] === 'number' ? dest[0] + 1 : (await doc.getPageIndex(dest[0])) + 1;
        } catch (e) { /* unresolvable entry */ }
        out.push({ title: it.title, page: n, depth });
        await walk(it.items, depth + 1);
      }
    }
    await walk(items, 0);
    return out;
  }

  function openContents(tab) {
    if (!pdf) return;
    openSheet(body => {
      const doc = store.get(fp);
      const tabs = [['contents', 'Contents'], ['bookmarks', 'Bookmarks'], ['notes', 'Notes']];
      body.innerHTML = `<div class="seg">${tabs.map(([k, l]) => `<button data-t="${k}" aria-selected="${k === tab}">${l}</button>`).join('')}</div><div class="scroll list"></div>`;
      const list = body.querySelector('.list');
      const go = n => { closeSheet(); goTo(n); };
      let html = '';
      if (tab === 'contents') {
        html = outline.length
          ? outline.map((o, i) => `<button class="li" data-i="${i}" style="padding-left:${16 + o.depth * 16}px"><span class="t">${esc(o.title)}</span><span class="n">${o.page ?? ''}</span></button>`).join('')
          : '<p class="none">This book has no table of contents.</p>';
      } else if (tab === 'bookmarks') {
        const bms = [...doc.bookmarks].sort((a, b) => a.page - b.page);
        html = bms.length
          ? bms.map(b => `<div class="li"><button class="go" data-p="${b.page}"><span class="t">${esc(b.label)}</span><span class="n">${b.page}</span></button><button class="rmb" data-id="${b.id}" aria-label="Remove bookmark">✕</button></div>`).join('')
          : '<p class="none">No bookmarks yet. Tap the bookmark button at the top to add one.</p>';
      } else {
        const hs = [...doc.highlights].sort((a, b) => a.page - b.page || a.created - b.created);
        html = hs.length
          ? hs.map(h => `<button class="li hl" data-p="${h.page}"><span class="dot" style="background:${COLOR_VALUE[h.color] || COLOR_VALUE.yellow}"></span><span class="q">${esc(h.text)}${h.note ? `<span class="c">${esc(h.note)}</span>` : ''}</span><span class="n">${h.page}</span></button>`).join('')
          : '<p class="none">No highlights yet. Select text on a page to highlight it.</p>';
      }
      list.innerHTML = html;
      list.querySelectorAll('[data-i]').forEach(b => { b.onclick = () => { const o = outline[+b.dataset.i]; if (o.page) go(o.page); }; });
      list.querySelectorAll('[data-p]').forEach(b => { b.onclick = () => go(+b.dataset.p); });
      list.querySelectorAll('.rmb').forEach(b => { b.onclick = () => { store.removeBookmark(fp, b.dataset.id); updatePage(); openContents('bookmarks'); }; });
      body.querySelectorAll('[data-t]').forEach(b => { b.onclick = () => openContents(b.dataset.t); });
    });
  }

  // ---------- search
  const findbar = $('findbar'), findInput = $('find-input');
  function find(again, previous) {
    const query = findInput.value.trim();
    if (!query) { $('find-count').textContent = ''; eventBus.dispatch('find', { source: null, type: '', query: '', highlightAll: true }); return; }
    eventBus.dispatch('find', { source: null, type: again ? 'again' : '', query, caseSensitive: false, entireWord: false,
      highlightAll: true, findPrevious: !!previous, matchDiacritics: false });
  }
  function hideFind() {
    findbar.hidden = true;
    screen.classList.remove('finding');
    if (findInput.value) { findInput.value = ''; find(); }
  }
  $('r-search').onclick = () => { findbar.hidden = false; screen.classList.add('finding'); screen.classList.remove('bare'); findInput.focus(); };
  $('find-close').onclick = hideFind;
  let findTimer = 0;
  findInput.oninput = () => { clearTimeout(findTimer); findTimer = setTimeout(() => find(false), 350); };
  findbar.onsubmit = e => { e.preventDefault(); find(true); findInput.blur(); };
  $('find-next').onclick = () => find(true);
  $('find-prev').onclick = () => find(true, true);
  const showCount = m => {
    const { current = 0, total = 0 } = (m && m.matchesCount) || {};
    $('find-count').textContent = findInput.value.trim() ? (total ? `${current} of ${total}` : 'No matches') : '';
  };
  eventBus.on('updatefindmatchescount', showCount);
  eventBus.on('updatefindcontrolstate', showCount);

  return {
    open, close,
    get openFp() { return fp; },
    /** The other device changed this book's data: redraw what's visible, keep the page. */
    refresh() { if (pdf) { drawHighlights(page()); updatePage(); } },
  };
}
