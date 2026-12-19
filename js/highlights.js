// ui/js/highlights.js: turns text selections into highlights, draws them, and runs the popup.
// Rects are stored in PDF user space ([x1, y1, x2, y2]) so they survive any zoom level.
export const COLORS = ['yellow', 'blue', 'green', 'red'];

export function createHighlights({ store, popup, onChange }) {
  let state = null; // { tab, page, rects, text, h }

  popup.innerHTML =
    '<div class="sw">' +
    COLORS.map(c => `<button data-color="${c}" style="background:var(--hl-${c})" aria-label="${c} highlight" aria-pressed="false"></button>`).join('') +
    '<button class="del" hidden>Delete</button></div>' +
    '<textarea placeholder="Add a note" aria-label="Note" hidden></textarea>';
  const note = popup.querySelector('textarea');
  const del = popup.querySelector('.del');

  function attach(tab) {
    const v = tab.viewer;
    v.addEventListener('pagerendered', e => draw(tab, e.detail.page));
    v.addEventListener('textlayerrendered', e => draw(tab, e.detail.page));
    v.el.addEventListener('mouseup', e => setTimeout(() => onMouseUp(tab, e), 0));
    v.el.addEventListener('scroll', () => { if (!popup.hidden && document.activeElement !== note) close(); }, { passive: true });
    // Pages already rendered before attach() would never get a render event: draw them now.
    for (const page of new Set(store.get(tab.fingerprint).highlights.map(h => h.page))) draw(tab, page);
  }

  function draw(tab, n) {
    const pv = tab.viewer.pageView(n);
    if (!pv?.div || !tab.fingerprint) return;
    let layer = pv.div.querySelector(':scope > .hl-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'hl-layer';
      const canvas = pv.div.querySelector(':scope > .canvasWrapper');
      if (canvas) canvas.after(layer); else pv.div.prepend(layer); // above the canvas, below the text layer
    }
    layer.replaceChildren();
    const vp = pv.viewport;
    for (const h of store.get(tab.fingerprint).highlights) {
      if (h.page !== n) continue;
      for (const r of h.rects) {
        // pdf.js 6 has no convertToViewportRectangle: convert the two corners.
        const [x1, y1] = vp.convertToViewportPoint(r[0], r[1]);
        const [x2, y2] = vp.convertToViewportPoint(r[2], r[3]);
        const d = document.createElement('div');
        d.style.left = (Math.min(x1, x2) / vp.width) * 100 + '%';
        d.style.top = (Math.min(y1, y2) / vp.height) * 100 + '%';
        d.style.width = (Math.abs(x2 - x1) / vp.width) * 100 + '%';
        d.style.height = (Math.abs(y2 - y1) / vp.height) * 100 + '%';
        d.style.background = `var(--hl-${h.color})`;
        layer.append(d);
      }
    }
  }

  function pageAt(tab, node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    const pageDiv = el?.closest('.page');
    if (!pageDiv || !tab.viewer.el.contains(pageDiv)) return null;
    const page = Number(pageDiv.dataset.pageNumber);
    return { page, div: pageDiv, pv: tab.viewer.pageView(page) };
  }

  function onMouseUp(tab, e) {
    if (popup.contains(e.target) || !tab.fingerprint) return;
    const sel = getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount) {
      const range = sel.getRangeAt(0);
      const at = pageAt(tab, range.startContainer);
      if (!at) return;
      const box = at.div.getBoundingClientRect();
      const rects = [];
      for (const r of range.getClientRects()) {
        // A highlight belongs to one page: clip to the page where the selection starts.
        const left = Math.max(r.left, box.left), right = Math.min(r.right, box.right);
        const top = Math.max(r.top, box.top), bottom = Math.min(r.bottom, box.bottom);
        if (right - left < 1 || bottom - top < 1) continue;
        const [ax, ay] = at.pv.viewport.convertToPdfPoint(left - box.left, top - box.top);
        const [bx, by] = at.pv.viewport.convertToPdfPoint(right - box.left, bottom - box.top);
        rects.push([Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)].map(v => Math.round(v * 10) / 10));
      }
      const merged = mergeRects(rects);
      if (!merged.length) return;
      const text = sel.toString().replace(/\s+/g, ' ').trim().slice(0, 500);
      open({ tab, page: at.page, rects: merged, text, h: null }, e.clientX, e.clientY);
      return;
    }
    // A plain click: is it on an existing highlight?
    const at = pageAt(tab, e.target);
    if (!at) return;
    const box = at.div.getBoundingClientRect();
    const [px, py] = at.pv.viewport.convertToPdfPoint(e.clientX - box.left, e.clientY - box.top);
    const hit = store.get(tab.fingerprint).highlights.find(h =>
      h.page === at.page && h.rects.some(([x1, y1, x2, y2]) => px >= x1 && px <= x2 && py >= y1 && py <= y2));
    if (hit) open({ tab, page: at.page, rects: hit.rects, text: hit.text, h: hit }, e.clientX, e.clientY);
  }

  function open(next, x, y) {
    state = next;
    popup.querySelectorAll('[data-color]').forEach(b => b.setAttribute('aria-pressed', String(next.h?.color === b.dataset.color)));
    note.hidden = !next.h;
    del.hidden = !next.h;
    note.value = next.h?.note || '';
    popup.hidden = false;
    const w = popup.offsetWidth, h = popup.offsetHeight;
    popup.style.left = Math.min(Math.max(8, x - w / 2), innerWidth - w - 8) + 'px';
    popup.style.top = (y + 14 + h > innerHeight - 30 ? y - h - 14 : y + 14) + 'px';
  }

  function close() {
    popup.hidden = true;
    state = null;
  }

  popup.addEventListener('click', e => {
    if (!state) return;
    const swatch = e.target.closest('[data-color]');
    const fp = state.tab.fingerprint;
    if (swatch) {
      if (state.h) {
        store.updateHighlight(fp, state.h.id, { color: swatch.dataset.color });
      } else {
        state.h = store.addHighlight(fp, { page: state.page, rects: state.rects, text: state.text, color: swatch.dataset.color });
        getSelection().removeAllRanges();
        note.hidden = false;
        del.hidden = false;
        note.focus();
      }
      popup.querySelectorAll('[data-color]').forEach(b => b.setAttribute('aria-pressed', String(b === swatch)));
      draw(state.tab, state.page);
      onChange();
    } else if (e.target === del && state.h) {
      store.removeHighlight(fp, state.h.id);
      draw(state.tab, state.page);
      onChange();
      close();
    }
  });

  note.addEventListener('input', () => {
    if (!state?.h) return;
    store.updateHighlight(state.tab.fingerprint, state.h.id, { note: note.value });
    onChange();
  });
  note.addEventListener('keydown', e => e.stopPropagation());
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !popup.hidden) close(); });
  document.addEventListener('mousedown', e => { if (!popup.hidden && !popup.contains(e.target)) close(); });

  return { attach, draw, close };
}

/**
 * Selection rects come per text span. Drop outliers (pdf.js's tall end-of-content box),
 * then join pieces that sit on the same line and touch.
 */
export function mergeRects(rects) {
  if (!rects.length) return [];
  const heights = rects.map(r => r[3] - r[1]).sort((a, b) => a - b);
  const median = heights[Math.floor(heights.length / 2)];
  const out = [];
  for (const r of rects.filter(r => r[3] - r[1] <= median * 2.5).sort((a, b) => b[3] - a[3] || a[0] - b[0])) {
    const line = out.find(o => Math.abs(o[1] - r[1]) < 2 && Math.abs(o[3] - r[3]) < 2 && r[0] <= o[2] + 2 && r[2] >= o[0] - 2);
    if (line) {
      line[0] = Math.min(line[0], r[0]);
      line[2] = Math.max(line[2], r[2]);
    } else {
      out.push([...r]);
    }
  }
  return out;
}
