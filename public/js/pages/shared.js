import { h, pill, exampleTag, fmtDay, icon } from '../ui.js';

export const catLabel = (cfg, slug) => cfg.categories.find((c) => c.slug === slug)?.label || 'Other';

export function letterCard(it, cfg) {
  return h('a', { class: 'lcard', href: `/letter/${it.id}` },
    h('div', { class: 'lcard__top' }, pill(catLabel(cfg, it.category)), it.example && cfg.exampleLabels ? exampleTag() : null),
    h('h3', { class: 'lcard__title' }, it.title),
    h('p', { class: 'lcard__excerpt' }, it.excerpt),
    h('div', { class: 'lcard__meta' }, h('span', null, fmtDay(it.day)), it.echo ? h('span', null, icon('echo', { size: 14 }), ' echo') : h('span', null, `${it.words} words`)));
}

export const supportNote = (cfg) => h('div', { class: 'callout callout--care', role: 'note' },
  h('h3', null, 'If this is about you right now'),
  h('p', { class: 'muted' }, cfg.resources.intro),
  h('ul', null, cfg.resources.items.map((r) => h('li', null, h('strong', null, `${r.region}: `), r.url ? h('a', { href: r.url, rel: 'noopener noreferrer', target: '_blank' }, r.name) : r.name, `. ${r.detail}`))));
