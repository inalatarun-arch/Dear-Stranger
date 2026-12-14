import { h, button, emptyState } from '../ui.js';
import { api, getConfig } from '../api.js';
import { letterCard } from './shared.js';

export default async function render({ params }) {
  const cfg = await getConfig();
  const r = await api.get(`/api/collections/${encodeURIComponent(params.slug)}`);
  const c = r.collection;
  return { title: c.title, node: h('div', { class: 'container page' },
    h('div', { class: 'panel panel--soft find-hero' },
      h('h1', { class: 'h1' }, c.title), h('p', null, c.blurb),
      h('p', { class: 'muted' }, 'Gathered by theme and reshuffled each week. Popularity plays no part.')),
    h('div', { class: 'pad-top' }, r.items.length
      ? h('div', { class: 'grid-cards' }, r.items.map((i) => letterCard(i, cfg)))
      : emptyState({ title: 'This shelf is still empty', text: 'Letters appear here as people write them.', action: button({ label: 'Write a letter', href: '/write', icon: 'pen' }) })),
    h('div', { class: 'row pad-top' }, button({ label: 'Back to all letters', href: '/discover', variant: 'ghost', icon: 'arrow' }))),
  motion(g) { g.from('.find-hero, .grid-cards .lcard', { y: 14, opacity: 0, duration: 0.55, ease: 'power3.out', stagger: 0.06 }); } };
}
