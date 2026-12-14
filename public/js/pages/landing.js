import { h, button, pill, exampleTag, fmtDay, icon, toast } from '../ui.js';
import { api, getConfig } from '../api.js';
import { letterCard } from './shared.js';

const step = (verb, text) => h('li', null, h('h3', { class: 'steps__verb' }, verb), h('p', null, text));

export default async function render({ navigate }) {
  const cfg = await getConfig();
  const [today, latest] = await Promise.all([
    api.get('/api/letters/today').catch(() => ({ letter: null })),
    api.get('/api/letters?limit=3').catch(() => ({ items: [] })),
  ]);
  const featured = today.letter || latest.items[0] || null;

  // One real letter sits next to the headline, so the first thing a visitor can do is read.
  const letterCardEl = featured
    ? h('a', { class: 'hero-letter', href: `/letter/${featured.id}` },
      h('div', { class: 'hero-letter__meta' }, pill(today.letter ? 'Letter of the day' : 'New today', 'pill--accent'), cfg.exampleLabels && featured.example ? exampleTag() : h('span', { class: 'mono faint' }, fmtDay(featured.day))),
      h('h2', { class: 'hero-letter__title' }, featured.title),
      h('div', { class: 'hero-letter__body' }, h('p', null, featured.excerpt)),
      h('span', { class: 'hero-letter__more' }, 'Keep reading', icon('arrow', { size: 18 })))
    : h('div', { class: 'hero-letter' }, h('h2', { class: 'hero-letter__title' }, 'No letters yet.'), h('p', { class: 'hero-letter__body' }, 'Yours could be the first one a stranger finds.'), button({ label: 'Write a letter', href: '/write', icon: 'pen' }));

  const hero = h('section', { class: 'hero' }, h('div', { class: 'container hero__grid' },
    h('div', { class: 'hero__copy' },
      h('h1', { class: 'display' }, 'Somewhere, someone might understand.'),
      h('p', { class: 'lead' }, 'Write the letter you cannot send, or read one a stranger left. There are no accounts and no likes.'),
      h('div', { class: 'hero__cta' },
        button({ label: 'Read today’s letter', href: featured ? `/letter/${featured.id}` : '/discover', size: 'lg', icon: 'book' }),
        button({ label: 'Write a letter', href: '/write', size: 'lg', variant: 'white', icon: 'pen' }))),
    letterCardEl));

  const pick = async (e, mood) => {
    e.preventDefault();
    try {
      const r = await api.get(`/api/letters/random${mood ? `?mood=${mood}` : ''}`);
      if (r.id) navigate(`/letter/${r.id}`); else toast('There are no letters on that shelf yet.');
    } catch (er) { toast(er.message, 'error'); }
  };

  const moods = h('section', { class: 'section container' },
    h('div', { class: 'section-head' }, h('h2', { class: 'h1' }, 'What do you feel like reading?')),
    h('div', { class: 'mood' },
      h('a', { class: 'panel panel--accent mood__lead', href: '/discover?mood=light', onclick: (e) => pick(e, 'light') },
        h('h3', { class: 'h1' }, 'Something lighter'),
        h('p', null, 'Letters about gratitude, hope and love. Nothing heavy, and nothing flagged for care.')),
      h('a', { class: 'panel mood__tile', href: '/discover#find', onclick: (e) => pick(e, '') },
        h('h3', { class: 'h3' }, 'Anything at all'),
        h('p', { class: 'muted' }, 'One letter picked at random. Every letter has the same chance.')),
      h('a', { class: 'panel mood__tile', href: '/discover?cat=unsent' },
        h('h3', { class: 'h3' }, 'From the unsent shelf'),
        h('p', { class: 'muted' }, 'Written to someone who will never read it.'))));

  const how = h('section', { class: 'section container' },
    h('h2', { class: 'h1' }, 'How it works'),
    h('ol', { class: 'steps pad-top' },
      step('Write', 'Write a letter and pick a category. There is no sign-up. Your device keeps a private key, so only you can delete the letter later.'),
      step('Be read', 'Strangers find it at random, by category, or as the letter of the day. Letters are public, so write with that in mind.'),
      step('Hear back', 'A reader can send a short kindness or write a letter of their own in answer. Nothing is liked, ranked or threaded.')));

  const recent = latest.items.length ? h('section', { class: 'section container' },
    h('h2', { class: 'h1' }, 'New letters'),
    h('div', { class: 'grid-feature pad-top' }, latest.items.slice(0, 3).map((i) => letterCard(i, cfg))),
    h('div', { class: 'row pad-top' }, button({ label: 'See all letters', href: '/discover', variant: 'ghost', icon: 'arrow' }))) : null;

  const trust = h('section', { class: 'section container' },
    h('div', { class: 'panel panel--soft trust' },
      h('h2', { class: 'h1' }, 'What you will not find here'),
      h('ul', { class: 'explain trust__list' }, ['Accounts, profiles or follower counts', 'Likes, scores or trending lists', 'Analytics, trackers or third-party scripts', 'Counselling or emergency help'].map((t) => h('li', null, icon('check', { size: 20 }), t))),
      h('p', { class: 'muted' }, 'Saved letters, drafts and responses stay on your device. Public letters are public. The privacy page lists what the server keeps and who can see it.'),
      h('div', null, button({ label: 'Privacy, honestly', href: '/privacy', variant: 'white', size: 'sm', icon: 'arrow' }))));

  const note = cfg.exampleLabels ? h('p', { class: 'container section muted' }, 'Letters marked ', exampleTag(), ' are fictional samples written for this demo. They are not from real people.') : null;

  return {
    title: '',
    node: h('div', null, hero, moods, how, recent, trust, note),
    motion(g) {
      g.timeline({ defaults: { duration: 0.7, ease: 'power3.out' } })
        .from('.hero__copy > *', { y: 18, opacity: 0, stagger: 0.09 })
        .from('.hero-letter', { y: 26, opacity: 0, duration: 0.8 }, '<0.15');
      g.from('.mood > *', { y: 20, opacity: 0, duration: 0.6, ease: 'power3.out', stagger: 0.08, scrollTrigger: { trigger: '.mood', start: 'top 88%' } });
      g.from('.steps li', { y: 16, opacity: 0, duration: 0.55, ease: 'power3.out', stagger: 0.1, scrollTrigger: { trigger: '.steps', start: 'top 88%' } });
      g.from('.grid-cards .lcard', { y: 18, opacity: 0, duration: 0.55, ease: 'power3.out', stagger: 0.08, scrollTrigger: { trigger: '.grid-cards', start: 'top 90%' } });
      g.from('.trust', { y: 16, opacity: 0, duration: 0.6, ease: 'power3.out', scrollTrigger: { trigger: '.trust', start: 'top 90%' } });
    },
  };
}
