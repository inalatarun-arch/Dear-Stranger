import { h, clear, logoMark, button, icon, toast, errorState, skeletonCards, modal } from './ui.js';
import * as prefs from './prefs.js';
import { initMotion, enter } from './motion.js';
import { route, match, start, navigate } from './router.js';
import { init as initLibrary, isPersistent } from './library.js';
import { getConfig } from './api.js';

route('/', () => import('./pages/landing.js'));
route('/write', () => import('./pages/write.js'));
route('/discover', () => import('./pages/discover.js'));
route('/letter/:id', () => import('./pages/letter.js'));
route('/collection/:slug', () => import('./pages/collection.js'));
route('/me', () => import('./pages/me.js'));
route('/about', () => import('./pages/static.js').then((m) => ({ default: m.about })));
route('/privacy', () => import('./pages/static.js').then((m) => ({ default: m.privacy })));
route('/rules', () => import('./pages/static.js').then((m) => ({ default: m.rules })));
route('/safety', () => import('./pages/static.js').then((m) => ({ default: m.safety })));
route('/who', () => import('./pages/static.js').then((m) => ({ default: m.who })));

const shell = document.getElementById('shell');
let main;
let navEl;
let seq = 0;

function header() {
  const links = [
    ['/discover', 'Read'], ['/about', 'How it works'], ['/me', 'My desk'],
  ];
  navEl = h('nav', { class: 'nav', id: 'site-nav', 'aria-label': 'Main', 'data-open': 'false' },
    links.map(([href, label]) => h('a', { href }, label)),
    button({ label: 'Write a letter', href: '/write', size: 'sm', icon: 'pen' }));
  const toggle = h('button', { class: 'btn btn--ghost btn--sm nav-toggle', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'site-nav',
    onclick: () => { const open = navEl.dataset.open !== 'true'; navEl.dataset.open = String(open); toggle.setAttribute('aria-expanded', String(open)); } },
  icon('menu'), h('span', { class: 'sr-only' }, 'Menu'));
  return h('header', { class: 'site-header' }, h('div', { class: 'container site-header__in' },
    h('a', { class: 'logo', href: '/', 'aria-label': 'Dear Stranger, home' }, logoMark(), 'Dear Stranger'), toggle, navEl));
}

async function readingSettings() {
  const cur = prefs.get();
  const group = (key) => {
    const o = prefs.OPTIONS[key];
    const wrap = h('div', { class: 'settings-group', role: 'radiogroup', 'aria-label': o.label }, h('h3', null, o.label));
    const seg = h('div', { class: 'seg' });
    o.values.forEach(([v, label]) => {
      const b = h('button', { type: 'button', class: `chip ${cur[key] === v ? 'is-on' : ''}`, role: 'radio', 'aria-checked': String(cur[key] === v), onclick: () => {
        prefs.set({ [key]: v }); cur[key] = v;
        seg.querySelectorAll('button').forEach((x) => { const on = x === b; x.classList.toggle('is-on', on); x.setAttribute('aria-checked', String(on)); });
      } }, label);
      seg.append(b);
    });
    wrap.append(seg);
    return wrap;
  };
  await modal({ title: 'Reading settings', body: h('div', { class: 'stack' }, h('p', { class: 'muted' }, 'These stay in this browser. We never see them.'), group('theme'), group('text'), group('motion')), actions: [{ label: 'Done', value: true }] });
}

function footer() {
  const col = (t, items) => h('div', null, h('h2', null, t), items);
  const links = (arr) => arr.map(([href, l]) => h('a', { href }, l));
  return h('footer', { class: 'site-footer' }, h('div', { class: 'container' },
    h('div', { class: 'footer-grid' },
      h('div', { class: 'stack' },
        h('a', { class: 'logo', href: '/' }, logoMark(), 'Dear Stranger'),
        h('p', { class: 'muted' }, 'Letters between strangers. There are no accounts, feeds, likes or trackers.')),
      col('Read', links([['/discover', 'All letters'], ['/discover?cat=unsent', 'Unsent letters'], ['/collection/never-said', 'Collections']])),
      col('Write', links([['/write', 'Write a letter'], ['/me', 'My desk'], ['/rules', 'House rules']])),
      col('About', [...links([['/privacy', 'Privacy, honestly'], ['/safety', 'Safety and support'], ['/about', 'How it works'], ['/who', 'Who runs this']]),
        h('button', { class: 'linklike', type: 'button', onclick: readingSettings }, 'Reading settings')])),
    h('div', { class: 'footer-bottom' },
      h('span', null, 'Dear Stranger is a letters site. It is not therapy or emergency support.'),
      h('a', { href: '/safety' }, 'If you are in crisis, start here'))));
}

function buildShell() {
  main = h('main', { id: 'main', tabindex: '-1' });
  clear(shell).append(header(), main, footer());
}

async function render({ replace } = {}) {
  const my = ++seq;
  const url = new URL(location.href);
  const m = match(url.pathname);
  navEl.dataset.open = 'false';
  document.body.removeAttribute('data-calm');
  clear(main).append(h('div', { class: 'container page' }, skeletonCards(6)));
  let result;
  try {
    const mod = m ? await m.loader() : await import('./pages/static.js').then((x) => ({ default: x.notFound }));
    result = await mod.default({ params: m?.params || {}, query: url.searchParams, navigate });
  } catch (e) {
    if (my !== seq) return;
    const notFound = e && (e.status === 404 || e.code === 'not_found' || e.code === 'removed');
    result = { title: notFound ? 'Not found' : 'Something went wrong', node: h('div', { class: 'container page' },
      errorState({ title: notFound ? 'This one is not here' : 'That did not load', text: e?.message || 'Please try again.', onRetry: notFound ? null : () => render() })) };
  }
  if (my !== seq) return;
  const { node, title, calm, motion } = result.node ? result : { node: result };
  clear(main).append(node);
  document.title = title ? `${title} | Dear Stranger` : 'Dear Stranger: letters between strangers';
  enter(main, motion);
  if (calm) document.body.setAttribute('data-calm', '');
  navEl.querySelectorAll('a').forEach((a) => (a.pathname === url.pathname ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  if (!replace || !history.state?.scrolled) { if (url.hash) document.getElementById(url.hash.slice(1))?.scrollIntoView(); else scrollTo(0, 0); }
  if (!replace) main.focus({ preventScroll: true });
}

async function boot() {
  prefs.apply();
  initMotion();
  buildShell();
  await initLibrary();
  if (!isPersistent()) toast('Your browser is not letting Dear Stranger store anything, so your library will only last until you close this tab.', 'error');
  getConfig().catch(() => {});
  start(render);
  await render();
}
boot();
