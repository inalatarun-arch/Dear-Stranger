import { h, button, icon, exampleTag } from '../ui.js';
import { getConfig } from '../api.js';
import { supportNote } from './shared.js';

const page = (title, lead, ...kids) => ({ title, calm: true, node: h('div', { class: 'container page' }, h('div', { class: 'prose' },
  h('h1', { class: 'h1' }, title), lead ? h('p', { class: 'lead' }, lead) : null, ...kids)),
motion(g) { g.from('.prose > *', { y: 12, opacity: 0, duration: 0.5, ease: 'power3.out', stagger: 0.05 }); } });
const ul = (items) => h('ul', null, items.map((t) => h('li', null, t)));
const table = (head, rows) => h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, h('thead', null, h('tr', null, head.map((x) => h('th', null, x)))), h('tbody', null, rows.map((r) => h('tr', null, r.map((c) => h('td', null, c)))))));

export async function about() {
  const cfg = await getConfig();
  return page('How Dear Stranger works', 'A small place for the things you cannot say to anyone you know.',
    h('h2', null, 'Writing'), h('p', null, 'You write a letter and pick a category. There is no account. Your device makes a random private key for each letter and keeps it in your library, so only you can delete that letter later. Every letter gets its own key, which means your letters cannot be linked to each other.'),
    h('h2', null, 'Reading'), h('p', null, 'Ask for a random letter, read the letter of the day, search, browse a category or walk through a shelf. Nothing is ranked by popularity because nothing can be liked.'),
    h('h2', null, 'Responding'), h('p', null, 'A reader can send one of four short kindnesses (“I hear you.”, “Sending warmth.”, “A little hope.”, “I relate.”) or a few words of their own. The writer can switch responses off or remove any of them. Responses cannot be replied to.'),
    h('h2', null, 'Echoes'), h('p', null, 'If a letter makes you want to write one of your own, write an echo. It is a separate letter that links back to the one that inspired it. Echoes form a chain you can follow, and each one stands alone.'),
    h('h2', null, 'Your library'), h('p', null, 'The letters you wrote, saved, answered and drafted are listed under My desk. That list lives on your device. You can also keep an encrypted backup, which the server cannot read. The details are on the ', h('a', { href: '/privacy' }, 'privacy page'), '.'),
    h('h2', null, 'Time capsules'), h('p', null, 'You can seal a letter for up to five years. Readers cannot see it until the date. It is hidden, not encrypted, because the site holds the text. Do not treat it as a vault.'),
    cfg.exampleLabels ? h('p', { class: 'muted' }, 'Letters marked ', exampleTag(), ' are fictional samples written for this demo. They do not come from real people.') : null,
    h('div', { class: 'row' }, button({ label: 'Write a letter', href: '/write', icon: 'pen' }), button({ label: 'Find me a letter', href: '/discover#find', variant: 'white', icon: 'shuffle' })));
}

export function privacy() {
  return page('Privacy, honestly', 'Encryption and anonymity are different things. This page says what is protected and what is not.',
    h('h2', null, 'The short version'),
    ul(['Public letters and responses are public. Strangers have to be able to read them, so they are stored as plain text.',
      'We do not ask who you are. A letter is tied to you only by a random key that stays on your device.',
      'Your private library (what you saved, wrote, answered and drafted) stays on your device. If you back it up, it is encrypted in your browser before it is sent, and we cannot read it.',
      'There are no analytics, trackers, third-party scripts or fonts loaded from other sites.']),
    h('h2', null, 'What the server holds'),
    table(['Data', 'What is stored', 'Who can read it'], [
      ['Public letters and responses', 'The text, category and date, as plain text.', 'Everyone. Strangers need to read them.'],
      ['Who wrote a letter', 'A one-way hash of that letter’s random key, different for every letter.', 'Nobody can link it to you or to your other letters.'],
      ['Your IP address', 'Never stored with letters, responses, reports or logs. Abuse limits use a scrambled code that changes daily and is deleted within about a day.', 'It cannot be turned back into an address.'],
      ['Saved letters, drafts, your response list', 'Nothing, unless you turn on backup.', 'With backup, only scrambled bytes. The key never leaves your device.'],
      ['The Saved tab', 'To show your saved letters, your browser asks the server for them by reference number. The server sees those references while it answers that one request and does not store or log them.', 'Visible in transit to the server and your network, like any page you open.'],
      ['How many people read your letter', 'One number per letter. When a reader has stayed long enough, their browser adds 1. There is no list of readers, no time, no address, and nothing about what else they read.', 'Only the letter’s writer, using that letter’s key. Readers and moderators do not see it.'],
      ['Private notes you keep', 'Nothing. They stay in this browser. With backup on, they travel with the rest of your library as encrypted bytes.', 'Anyone who can open this browser on this device. With backup, only you.'],
      ['Reports', 'The reason, which letter, an optional note and the date. No reporter identity.', 'Moderators.'],
      ['Time capsules', 'Plain text, hidden from readers until the date.', 'Not encrypted. The server operator can read it.'],
      ['Capsule reminders', 'Nothing. The calendar file is made in your browser and says only that a letter opens that day.', 'You, and your calendar app, which may sync it to its own provider.'],
      ['Reading settings', 'Nothing. Colour, text size and motion choices stay in this browser.', 'You.']]),
    h('h2', null, 'What the administrator can and cannot do'),
    h('p', null, 'The administrator can see totals, review public letters and responses that were reported or held by automatic checks, remove them, change settings and categories, pick the letter of the day from published letters, and read an audit log of those actions.'),
    h('p', null, 'The administrator cannot see who wrote anything, see any private library, draft or saved letter, decrypt a backup (no admin key exists), see IP addresses, or act as a reader. The dashboard does not merely hide these things. The server has no queries that return them, and an automated test suite checks the database contents and the admin routes for exactly this.'),
    h('h2', null, 'How backup encryption works'),
    ul(['Your device makes a random 32-byte secret and shows it to you as a recovery key.',
      'Two separate values come from that secret. One proves to the server which backup is yours, and the other encrypts the data with AES-256-GCM. The server sees only a hash of the first and never sees the second.',
      'The encrypted copy is padded, so its size does not reveal exactly how much you have saved.']),
    h('h2', null, 'What we cannot promise'),
    ul(['A website delivers its own code. Someone who controlled this server could ship altered code that reads your library as you type. Strict browser rules and a published file manifest (/build.json) make that harder to do and easier to spot, but they do not rule it out.',
      'Your internet provider and the host can see that you connected to Dear Stranger, and when.',
      'The way you write can identify you. Leave out details that would.',
      'Anyone can screenshot or copy a public letter. Deleting a letter removes it here and nowhere else.',
      'Deleting a letter erases its text from the live database and its log straight away. Database backups made by the operator can hold it for up to 14 days.',
      'Automated moderation is keyword-based and misses things. Reports and human review cover the rest.',
      'The read count is approximate. A reader who reloads can be counted twice, and several people on one network may be counted more than once. It shows that people stayed. It does not show that anyone was helped.',
      'We cannot contact you, so a time capsule cannot notify you when it opens. A calendar reminder is yours to set, and nobody can promise a small site will still exist in five years.',
      'This is not a counselling service, and nobody monitors letters for people in danger.']),
    h('p', null, 'If this page says one thing and the site does another, that is a bug, and we want to hear about it.'));
}

export function rules() {
  return page('House rules', 'There are few of them, and kindness comes first.',
    h('h2', null, 'Please do'), ul(['Write as yourself, to someone, about something real.', 'Be kind when you respond, and skip advice nobody asked for.', 'Leave out names, phone numbers, addresses and anything that could identify you or someone else.']),
    h('h2', null, 'Please do not'), ul(['Threaten, harass or target anyone, or name real people to shame them.', 'Post hateful, sexual or exploitative content, or anything involving minors.', 'Advertise, run scams, or post links and handles that pull people elsewhere.', 'Encourage anyone to hurt themselves.']),
    h('h2', null, 'When something breaks the rules'),
    h('p', null, 'Automatic checks hold some things for a person to read before they appear. Anyone can report a letter or response, anonymously. A serious report hides the text until a person has looked at it. Removing text erases it. Nobody is shadow-banned or ranked, because there are no accounts to do that to.'),
    h('p', null, 'Letters about pain, grief and struggle are welcome and are never silenced for being sad. They stay off the letter of the day and the lighter shelf, and they carry a note about support.'));
}

export async function safety() {
  const cfg = await getConfig();
  return page('Safety and support', 'Dear Stranger is a place to be heard by strangers. It cannot help you in an emergency.',
    supportNote(cfg),
    h('h2', null, 'What Dear Stranger cannot do'),
    ul(['Nobody reads letters in real time or checks on the people who write them.', 'We cannot see who you are, so we cannot send help to you.', 'Responses come from strangers and are not advice.']),
    h('h2', null, 'If a letter worries you'),
    h('p', null, 'Use “Report” on the letter and choose the reason about someone who may be in danger. A person will look at it quickly, and the letter is hidden until then. We cannot identify or contact the writer, so if you think someone is in immediate danger, call your local emergency services.'));
}

// The five lines a visitor needs before trusting a stranger-run site, plus who pays and who it is for.
export function who() {
  return page('Who runs this', 'One person runs Dear Stranger as a personal project. Here is what that means in practice.',
    h('h2', null, 'What we keep, in five lines'),
    h('ol', null, [
      'Public letters and responses are plain text that anyone can read.',
      'We do not store your name, email or IP address.',
      'Your private library stays on your device unless you turn on encrypted backup.',
      'There are no analytics, trackers or third-party scripts.',
      'A reader count is one number per letter, with no list of who read it.'].map((t) => h('li', null, t))),
    h('p', null, 'The ', h('a', { href: '/privacy' }, 'privacy page'), ' has the full table and the limits of these promises.'),
    h('h2', null, 'Who pays for it'),
    h('p', null, 'The person who runs the site pays for hosting. There are no ads, sponsors, investors or paid tiers, and nothing is sold.'),
    h('h2', null, 'Who it is for'),
    h('p', null, 'Dear Stranger is meant for people aged 18 and over. There is no age check, because checking would mean collecting the kind of data this site is built to avoid. If you are under 18, please wait.'),
    h('h2', null, 'Contact'),
    h('p', null, 'Use “Report” on any letter to reach a moderator. Reports are anonymous, so we cannot reply to them.'));
}

export function notFound() {
  return { title: 'Not found', node: h('div', { class: 'container page' }, h('div', { class: 'state' },
    h('div', { class: 'state__icon' }, icon('info', { size: 28 })), h('h1', { class: 'h1' }, 'Nothing here'), h('p', null, 'That page does not exist. Maybe it was never sent.'), button({ label: 'Go home', href: '/', icon: 'arrow' }))) };
}
