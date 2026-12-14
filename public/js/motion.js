// Motion layer.
//
// The animations in this site are written against GSAP's API: gsap.context, gsap.timeline, from/to/fromTo,
// stagger, named eases such as "power3.out", position strings such as "<" and "-=0.2", and a scrollTrigger
// option with a start of "top 85%".
//
// GSAP itself is not bundled. If you place the official gsap.min.js (and optionally ScrollTrigger.min.js)
// in public/vendor/, this file loads them from our own origin and the real library runs the animations.
// Without them, a small stand-in below implements only the subset used here, on top of the Web Animations
// API. It is not GSAP and does not claim to be.
//
// Rules this file follows:
//  * Only transform and opacity are animated.
//  * Nothing runs when the reader prefers reduced motion, or chose "Calm" in Reading settings.
//  * Everything created for a page is reverted when the next page renders, so a new navigation
//    always takes over from wherever the old animation was.

let real = null;
let pageCtx = null;

export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'calm';

// Cubic-bezier equivalents of GSAP's power eases (powerN.out is the "easeOut" of degree N+1).
const EASES = {
  none: 'linear', linear: 'linear',
  'power1.out': 'cubic-bezier(0.5, 1, 0.89, 1)', 'power2.out': 'cubic-bezier(0.33, 1, 0.68, 1)',
  'power3.out': 'cubic-bezier(0.25, 1, 0.5, 1)', 'power4.out': 'cubic-bezier(0.22, 1, 0.36, 1)',
  'power1.in': 'cubic-bezier(0.11, 0, 0.5, 0)', 'power2.in': 'cubic-bezier(0.32, 0, 0.67, 0)', 'power3.in': 'cubic-bezier(0.5, 0, 0.75, 0)',
  'power2.inOut': 'cubic-bezier(0.65, 0, 0.35, 1)', 'expo.out': 'cubic-bezier(0.16, 1, 0.3, 1)',
};

// ───────────── stand-in ─────────────
let bag = [];          // animations and observers created for the current page
let scope = null;

const listOf = (t) => {
  if (!t) return [];
  if (typeof t === 'string') return [...(scope || document).querySelectorAll(t)];
  if (t.nodeType) return [t];
  return [...t].filter((x) => x && x.nodeType);
};

function stateOf(v) {
  const o = {};
  const tx = v.xPercent != null ? `${v.xPercent}%` : `${v.x ?? 0}px`;
  const ty = v.yPercent != null ? `${v.yPercent}%` : `${v.y ?? 0}px`;
  const t = [];
  if (v.x != null || v.y != null || v.xPercent != null || v.yPercent != null) t.push(`translate(${tx}, ${ty})`);
  if (v.scale != null) t.push(`scale(${v.scale})`);
  if (v.rotation != null) t.push(`rotate(${v.rotation}deg)`);
  if (t.length) o.transform = t.join(' ');
  const op = v.autoAlpha ?? v.opacity;
  if (op != null) o.opacity = String(op);
  return o;
}
const IDENTITY = { transform: 'none', opacity: '1' };
const RESERVED = new Set(['duration', 'delay', 'ease', 'stagger', 'onComplete', 'scrollTrigger', 'overwrite', 'immediateRender']);
const split = (vars) => { const props = {}; for (const k of Object.keys(vars)) if (!RESERVED.has(k)) props[k] = vars[k]; return props; };

function observeOnce(el, start, fn) {
  const m = /(\d+)%/.exec(start || 'top 85%');
  const bottom = 100 - (m ? Number(m[1]) : 85);
  const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { io.disconnect(); fn(); } }, { rootMargin: `0px 0px -${bottom}% 0px`, threshold: 0.01 });
  io.observe(el);
  bag.push({ cancel: () => io.disconnect() });
}

function run(kind, targets, a, b, at = 0) {
  const vars = kind === 'fromTo' ? b : a;
  const els = listOf(targets);
  const { duration = 0.5, delay = 0, ease = 'power3.out', stagger = 0, onComplete, scrollTrigger } = vars;
  const from = kind === 'from' ? stateOf(split(a)) : kind === 'fromTo' ? stateOf(split(a)) : null;
  const to = kind === 'to' ? stateOf(split(a)) : kind === 'fromTo' ? stateOf(split(b)) : null;
  const keys = [...new Set([...Object.keys(from || {}), ...Object.keys(to || {})])];
  els.forEach((el, i) => {
    const frames = {};
    for (const k of keys) {
      const A = from ? (from[k] ?? IDENTITY[k]) : undefined;
      const B = to ? (to[k] ?? IDENTITY[k]) : IDENTITY[k];
      frames[k] = from ? [A, B] : [B];
    }
    const anim = el.animate(frames, { duration: duration * 1000, delay: (at + delay + i * stagger) * 1000, easing: EASES[ease] || EASES['power3.out'], fill: kind === 'from' ? 'backwards' : 'both' });
    bag.push(anim);
    if (onComplete && i === els.length - 1) anim.onfinish = onComplete;
    if (scrollTrigger) {
      anim.pause();
      observeOnce(scrollTrigger.trigger ? (listOf(scrollTrigger.trigger)[0] || el) : el, scrollTrigger.start, () => anim.play());
    }
  });
}

function timeline(opts = {}) {
  const d = opts.defaults || {};
  let end = 0; let lastStart = 0;
  const place = (pos) => {
    if (pos == null) return end;
    if (typeof pos === 'number') return pos;
    const m = /^([<>]?)([+-]=)?(-?\d*\.?\d+)?$/.exec(String(pos).trim());
    if (!m) return end;
    const base = m[1] === '<' ? lastStart : end;
    const n = m[3] ? Number(m[3]) : 0;
    if (m[2]) return base + (m[2] === '-=' ? -n : n);
    return base + (m[1] ? n : 0);
  };
  const tl = {
    to(t, v, pos) { return add('to', t, v, null, pos); },
    from(t, v, pos) { return add('from', t, v, null, pos); },
    fromTo(t, a, b, pos) { return add('fromTo', t, a, b, pos); },
    revert() {},
  };
  function add(kind, t, a, b, pos) {
    const vars = kind === 'fromTo' ? { ...d, ...b } : { ...d, ...a };
    const dur = vars.duration ?? 0.5;
    const start = Math.max(0, place(pos));
    const n = listOf(t).length || 1;
    if (kind === 'fromTo') run(kind, t, a, vars, start); else run(kind, t, vars, null, start);
    lastStart = start; end = Math.max(end, start + dur + (vars.stagger || 0) * (n - 1));
    return tl;
  }
  return tl;
}

const standIn = {
  isStandIn: true,
  to: (t, v) => run('to', t, v), from: (t, v) => run('from', t, v), fromTo: (t, a, b) => run('fromTo', t, a, b),
  timeline,
  context(fn, scopeEl) {
    const prev = bag; const prevScope = scope;
    const mine = []; bag = mine; scope = scopeEl && scopeEl.nodeType ? scopeEl : null;
    try { fn(); } finally { bag = prev; scope = prevScope; }
    return { revert() { mine.forEach((a) => { try { a.cancel(); } catch { /* already gone */ } }); mine.length = 0; } };
  },
};

// ───────────── public API ─────────────
const lib = () => real || standIn;

async function loadScript(src) {
  await new Promise((resolve, reject) => {
    const s = document.createElement('script'); s.src = src; s.onload = resolve; s.onerror = () => reject(new Error(src));
    document.head.append(s);
  });
}

/** Use the real GSAP when the site owner has added it to public/vendor/. Never blocks the page for long. */
export async function initMotion() {
  try {
    const m = await (await fetch('/build.json', { cache: 'no-store' })).json();
    if (!m.files || !m.files['/vendor/gsap.min.js']) return;
    await loadScript('/vendor/gsap.min.js');
    if (m.files['/vendor/ScrollTrigger.min.js']) { await loadScript('/vendor/ScrollTrigger.min.js'); window.gsap.registerPlugin(window.ScrollTrigger); }
    real = window.gsap;
  } catch { real = null; }
}
export const usingRealGsap = () => !!real;

/** Run a page's entrance. The previous page's animations are cancelled first, so a quick navigation never queues up. */
export function enter(root, build) {
  pageCtx?.revert(); pageCtx = null;
  if (!build || reduced()) return;
  pageCtx = lib().context(() => build(lib()), root);
}

/** Fade rows of freshly added cards in, one after another, when they scroll into view. */
export function revealBatch(els, root) {
  if (reduced()) return;
  const list = [...els];
  if (!list.length) return;
  const g = lib();
  const c = g.context(() => g.from(list, { y: 14, opacity: 0, duration: 0.5, ease: 'power3.out', stagger: 0.06, scrollTrigger: { trigger: list[0], start: 'top 92%' } }), root);
  if (!pageCtx) pageCtx = c; else { const old = pageCtx; pageCtx = { revert() { old.revert(); c.revert(); } }; }
}

/** Short, symmetric in-and-out for transient things like toasts. Resolves when the exit finishes. */
export function appear(el) {
  if (reduced()) return;
  el.animate({ opacity: [0, 1], transform: ['translateY(10px)', 'none'] }, { duration: 260, easing: EASES['power3.out'] });
}
export function disappear(el) {
  return new Promise((resolve) => {
    if (reduced()) { resolve(); return; }
    const a = el.animate({ opacity: [1, 0], transform: ['none', 'translateY(10px)'] }, { duration: 200, easing: EASES['power2.in'], fill: 'forwards' });
    a.onfinish = resolve; a.oncancel = resolve;
  });
}
