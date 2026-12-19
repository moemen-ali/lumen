// phone/js/ui.js: screens, the toast, and the bottom sheet (slides up; drag it down or tap outside to close).
const $ = id => document.getElementById(id);

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const mb = n => (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';

export function show(screenId) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== screenId;
  document.body.dataset.screen = screenId;
}

let toastTimer = 0;
export function toast(text, ms = 3500) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

// ---------- bottom sheet
const sheetEl = $('sheet'), bodyEl = $('sheet-body'), scrim = $('scrim');
let onClose = null;

/** Opens the sheet. build(body) fills it; returns a close() function. */
export function openSheet(build, { close: closed } = {}) {
  if (!sheetEl.hidden) closeSheet();
  bodyEl.innerHTML = '';
  build(bodyEl);
  onClose = closed || null;
  scrim.hidden = false;
  sheetEl.hidden = false;
  sheetEl.style.transform = '';
  sheetEl.classList.remove('in');
  requestAnimationFrame(() => sheetEl.classList.add('in'));
  return closeSheet;
}

export function closeSheet() {
  if (sheetEl.hidden) return;
  sheetEl.hidden = true;
  scrim.hidden = true;
  sheetEl.classList.remove('in');
  bodyEl.innerHTML = '';
  const fn = onClose;
  onClose = null;
  if (fn) fn();
}
export const sheetOpen = () => !sheetEl.hidden;

scrim.addEventListener('click', closeSheet);

// Drag down to close, from the grab handle or anywhere while the content is scrolled to the top.
let drag = null;
sheetEl.addEventListener('touchstart', e => {
  if (e.touches.length !== 1) return;
  const scroller = e.target.closest('.scroll');
  if (scroller && scroller.scrollTop > 0) return;
  drag = { y: e.touches[0].clientY, dy: 0 };
}, { passive: true });
sheetEl.addEventListener('touchmove', e => {
  if (!drag) return;
  drag.dy = Math.max(0, e.touches[0].clientY - drag.y);
  if (drag.dy > 4) sheetEl.style.transform = `translateY(${drag.dy}px)`;
}, { passive: true });
sheetEl.addEventListener('touchend', () => {
  if (!drag) return;
  const far = drag.dy > 90;
  drag = null;
  sheetEl.style.transform = '';
  if (far) closeSheet();
});

/** A list of actions in the sheet. Resolves with the chosen value, or null. */
export function actionSheet(title, actions) {
  return new Promise(resolve => {
    let chosen = null;
    openSheet(body => {
      body.innerHTML = `<div class="s-head">${esc(title)}</div>` +
        actions.map((a, i) => `<button class="s-row${a.danger ? ' danger' : ''}" data-i="${i}">${esc(a.label)}</button>`).join('');
      body.querySelectorAll('[data-i]').forEach(b => {
        b.onclick = () => { chosen = actions[+b.dataset.i].value; closeSheet(); };
      });
    }, { close: () => resolve(chosen) });
  });
}
