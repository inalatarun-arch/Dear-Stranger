// UI toolkit. Everything is built with DOM APIs (createElement / textContent).
// There is deliberately no innerHTML anywhere: user text can never become markup.

import { appear, disappear } from './motion.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  append(el, kids);
  return el;
}
export function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
  return el;
}
export const add = (el, ...kids) => append(el, kids);
export function svg(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, String(v));
  for (const k of kids.flat()) if (k) el.append(k);
  return el;
}
export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

// ───────── Icons (24px, stroke) ─────────
const ICONS = {
  arrow: 'M5 12h14M13 6l6 6-6 6', pen: 'M4 20l4-1L19 8l-3-3L5 16l-1 4zM14 7l3 3', shuffle: 'M3 7h4l10 10h4M17 7h4M3 17h4l3-3M14 10l3-3M19 4l2 3-2 3M19 14l2 3-2 3',
  bookmark: 'M6 3h12v18l-6-4-6 4z', flag: 'M5 21V4M5 4h13l-2 4 2 4H5', echo: 'M4 12a8 8 0 0 1 16 0M8 12a4 4 0 0 1 8 0M12 12v.01', lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', check: 'M4 12l5 5L20 6', x: 'M5 5l14 14M19 5L5 19', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  key: 'M14 10a5 5 0 1 0-4 4l1 1h2v2h2v2h3v-3z', copy: 'M8 8h12v12H8zM4 16V4h12', heart: 'M12 20S4 14.5 4 9a4 4 0 0 1 8-1 4 4 0 0 1 8 1c0 5.500-8 11-8 11z',
  clock: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', shield: 'M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6z', book: 'M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19a2 2 0 0 1 2-2h13',
  download: 'M12 4v11M7 11l5 5 5-5M5 20h14', menu: 'M4 7h16M4 12h16M4 17h16', search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4', info: 'M12 8v.01M11 12h1v5h1M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
};
export function icon(name, { size = 20, label = '' } = {}) {
  const el = svg('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', focusable: 'false', ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }) });
  el.append(svg('path', { d: ICONS[name] || ICONS.info }));
  return el;
}

export function logoMark() {
  // A postmark: an outlined ring around a filled disc. One shape, one accent.
  const s = svg('svg', { viewBox: '0 0 32 32', class: 'logo__mark', 'aria-hidden': 'true', focusable: 'false' });
  s.append(svg('circle', { cx: 16, cy: 16, r: 14, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4 }), svg('circle', { cx: 16, cy: 16, r: 7.5, class: 'logo__disc' }));
  return s;
}

// ───────── Components ─────────
export function button({ label, variant = '', size = '', href, onClick, icon: ic, type = 'button', disabled = false, ariaLabel, className = '' } = {}) {
  const cls = `btn ${variant ? `btn--${variant}` : ''} ${size ? `btn--${size}` : ''} ${className}`.trim();
  const kids = [ic ? icon(ic) : null, label];
  if (href) return h('a', { class: cls, href, 'aria-label': ariaLabel }, kids);
  return h('button', { class: cls, type, onclick: onClick, disabled, 'aria-label': ariaLabel }, kids);
}
export function setBusy(btn, busy, label) {
  if (busy) { btn.dataset.label = btn.textContent; btn.disabled = true; clear(btn).append(h('span', { class: 'spinner', 'aria-hidden': 'true' }), label || 'One moment'); }
  else { btn.disabled = false; clear(btn).append(label ?? btn.dataset.label ?? ''); }
}
export const pill = (text, cls = '') => h('span', { class: `pill ${cls}` }, text);
export const exampleTag = () => h('span', { class: 'tag-example', title: 'Fictional example content written for this demo' }, 'Example');

export function toast(message, kind = '') {
  const host = document.getElementById('toasts');
  if (!host) return;
  const t = h('div', { class: `toast ${kind ? `toast--${kind}` : ''}`, role: kind === 'error' ? 'alert' : 'status' }, message);
  host.append(t);
  appear(t);
  setTimeout(() => disappear(t).then(() => t.remove()), kind === 'error' ? 7000 : 4200);
}

export function modal({ title, body, actions }) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'modal', 'aria-labelledby': 'modal-title' });
    const done = (v) => { disappear(dlg).then(() => { dlg.close(); dlg.remove(); resolve(v); }); };
    const acts = h('div', { class: 'modal__actions' }, actions.map((a) => button({ label: a.label, variant: a.variant, onClick: () => done(a.value), type: 'button' })));
    dlg.append(h('div', { class: 'modal__in' }, h('h2', { class: 'h2', id: 'modal-title' }, title), body, acts));
    dlg.addEventListener('cancel', () => { dlg.remove(); resolve(null); });
    document.body.append(dlg);
    dlg.showModal();
    appear(dlg);
  });
}
export const confirmDialog = ({ title, text, confirm = 'Yes', cancel = 'Cancel', danger = false }) =>
  modal({ title, body: h('p', { class: 'muted' }, text), actions: [{ label: cancel, variant: 'ghost', value: false }, { label: confirm, variant: danger ? 'orange' : '', value: true }] }).then((v) => v === true);

export function skeletonCards(n = 6) {
  return h('div', { class: 'grid-cards', 'aria-busy': 'true', 'aria-label': 'Loading' }, Array.from({ length: n }, () =>
    h('div', { class: 'panel' }, h('div', { class: 'skeleton', 'data-h': 'art' }), h('div', { class: 'skeleton skel-line' }), h('div', { class: 'skeleton skel-line skel-short' }))));
}
export function skeletonLetter() {
  return h('div', { class: 'paper', 'aria-busy': 'true', 'aria-label': 'Loading letter' }, h('div', { class: 'skeleton skel-title' }), ...Array.from({ length: 7 }, () => h('div', { class: 'skeleton skel-line' })));
}

export function emptyState({ title, text, action, art = 'pen' }) {
  return h('div', { class: 'state' }, h('div', { class: 'state__icon' }, icon(art, { size: 28 })), h('h2', { class: 'h3' }, title), text && h('p', null, text), action);
}
export function errorState({ title = 'That didn’t load', text = 'Something went wrong on our side, or your connection dropped.', onRetry }) {
  return h('div', { class: 'state', role: 'alert' }, h('div', { class: 'state__icon state__icon--warn' }, icon('info', { size: 28 })), h('h2', { class: 'h3' }, title), h('p', null, text), onRetry && button({ label: 'Try again', onClick: onRetry, variant: 'white' }));
}

/** Download a Blob as a file, entirely in the browser. */
export function download(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** Whole days from one YYYY-MM-DD to another (UTC). */
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000);

export const fmtDay = (d) => {
  if (!d) return '';
  const dt = new Date(`${d}T00:00:00Z`);
  return dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

/** Letter text → paragraphs (blank-line separated). Pure DOM, no markup. */
export function paragraphs(text) {
  return text.split(/\n{2,}/).map((p) => h('p', { text: p }));
}
