import { h, button, fmtDay, skeletonCards, emptyState, errorState, clear, toast, setBusy } from '../ui.js';
import { api, getConfig } from '../api.js';
import { letterCard } from './shared.js';

// A reader picks a feeling and gets one letter written under that heading. The server only filters by category.
const MOODS = [['hope', 'Something hopeful'], ['love', 'About love'], ['unsent', 'Never sent']];

export default async function render({ query, navigate }) {
  const cfg = await getConfig();
  const cat = query.get('cat') || '';
  const q = (query.get('q') || '').trim();
  const mood = query.get('mood') === 'light' ? 'light' : '';
  const [today] = await Promise.all([api.get('/api/letters/today').catch(() => ({ letter: null }))]);

  // Find a letter: random, optionally from the lighter shelf.
  const pickRandom = async (btn, m, catSlug) => {
    setBusy(btn, true, 'Looking');
    try {
      const qs = [m ? `mood=${m}` : '', catSlug ? `cat=${catSlug}` : ''].filter(Boolean).join('&');
      const r = await api.get(`/api/letters/random${qs ? `?${qs}` : ''}`);
      if (!r.id) { toast('There are no letters on that shelf yet.'); return; }
      navigate(`/letter/${r.id}`);
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(btn, false); }
  };
  const findBtn = button({ label: 'Find me a letter', size: 'lg', icon: 'shuffle', onClick: () => pickRandom(findBtn, mood) });
  const lightBtn = button({ label: 'Something lighter', variant: 'white', size: 'lg', onClick: () => pickRandom(lightBtn, 'light') });
  const find = h('div', { class: 'panel panel--accent find-hero b-7', id: 'find' },
    h('h2', { class: 'h1' }, 'Let a letter find you.'),
    h('p', null, 'One letter, picked at random. Nothing is ranked, and every letter has the same chance.'),
    h('div', { class: 'row' }, findBtn, lightBtn),
    h('div', { class: 'row', role: 'group', 'aria-label': 'Or pick a feeling' }, MOODS.filter(([slug]) => cfg.categories.some((c) => c.slug === slug)).map(([slug, label]) => {
      const b = button({ label, variant: 'quiet', size: 'sm', onClick: () => pickRandom(b, '', slug) }); return b; })));
  const lotd = today.letter
    ? h('a', { class: 'ticket b-5', href: `/letter/${today.letter.id}` },
      h('p', { class: 'eyebrow' }, `Letter of the day, ${fmtDay(today.day)}`),
      h('p', { class: 'h2' }, today.letter.title),
      h('p', { class: 'ticket__excerpt' }, today.letter.excerpt))
    : h('div', { class: 'panel b-5' }, h('h2', { class: 'h3' }, 'Letter of the day'), h('p', { class: 'muted' }, 'Nothing is picked yet. It needs a few letters to choose from.'));

  // Search and categories.
  const input = h('input', { class: 'input', type: 'search', name: 'q', value: q, placeholder: 'A word or phrase', 'aria-label': 'Search letters', maxlength: 80 });
  const form = h('form', { class: 'searchbar', role: 'search', onsubmit: (e) => { e.preventDefault(); const v = input.value.trim(); navigate(v ? `/discover?q=${encodeURIComponent(v)}${mood ? '&mood=light' : ''}` : '/discover'); } },
    input, button({ label: 'Search', type: 'submit', variant: 'white', icon: 'search' }));
  const link = (href, label, on) => h('a', { class: `chip ${on ? 'is-on' : ''}`, href, 'aria-pressed': String(on) }, label);
  const chips = h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter letters' },
    link('/discover', 'Latest', !cat && !q && !mood),
    link('/discover?mood=light', 'Lighter', mood === 'light' && !cat),
    cfg.categories.map((c) => link(`/discover?cat=${c.slug}`, c.label, cat === c.slug)));

  const colSection = h('section', { class: 'section' },
    h('h2', { class: 'h1' }, 'Shelves, not rankings'),
    h('div', { class: 'bento pad-top' }, cfg.collections.map((c, i) => h('a', { class: `panel ${i === 0 ? 'panel--soft b-6' : 'b-3'}`, href: `/collection/${c.slug}` },
      h('h3', { class: 'h3' }, c.title), h('p', { class: 'muted' }, c.blurb)))));

  const grid = h('div', { class: 'grid-cards' });
  const more = h('div', { class: 'row pad-top' });
  const status = h('div', { 'aria-live': 'polite' });
  let next = null; let busy = false;
  async function load(first) {
    if (busy) return; busy = true;
    if (first) clear(grid).append(...skeletonCards(6).children);
    try {
      const p = new URLSearchParams({ limit: '12' });
      if (cat) p.set('cat', cat); if (q) p.set('q', q); if (mood) p.set('mood', mood); if (!first && next) p.set('before', next);
      const r = await api.get(`/api/letters?${p}`);
      if (first) clear(grid);
      const added = r.items.map((i) => grid.appendChild(letterCard(i, cfg)));
      if (!first) import('../motion.js').then((m) => m.revealBatch(added, grid));
      next = r.next; clear(more);
      if (next) more.append(button({ label: 'Show more', variant: 'ghost', onClick: () => load(false) }));
      clear(status);
      if (first && !r.items.length) status.append(emptyState({ title: q ? 'Nothing matches that' : 'No letters here yet', text: q ? 'Try fewer or different words.' : 'This shelf is empty. You could change that.', action: button({ label: 'Write a letter', href: '/write', icon: 'pen' }) }));
    } catch (e) { clear(grid); clear(status).append(errorState({ text: e.message, onRetry: () => load(true) })); } finally { busy = false; }
  }
  load(true);

  const heading = q ? `Results for “${q}”` : cat ? cfg.categories.find((c) => c.slug === cat)?.label || 'Letters' : mood ? 'Lighter letters' : 'Latest letters';

  return { title: 'Read', node: h('div', { class: 'container page' },
    h('div', { class: 'page-head' }, h('h1', { class: 'h1' }, 'Read something from somewhere')),
    h('div', { class: 'bento' }, find, lotd),
    h('section', { class: 'section' }, h('div', { class: 'stack' }, form, chips), h('h2', { class: 'h2 pad-top' }, heading), h('div', { class: 'pad-top' }, grid, status, more)),
    colSection),
  motion(g) {
    g.from('.page-head, .bento > *', { y: 16, opacity: 0, duration: 0.6, ease: 'power3.out', stagger: 0.08 });
  } };
}
