import { h, clear, button, pill, icon, paragraphs, toast, setBusy, fmtDay, confirmDialog, download, modal } from '../ui.js';
import { promptForDay, indexForDay, anotherPrompt, archive } from '../prompts.js';
import { capsuleIcs } from '../ics.js';
import { enter } from '../motion.js';
import { api, getConfig, ApiError } from '../api.js';
import * as lib from '../library.js';
import { supportNote, catLabel } from './shared.js';

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

export default async function render({ query, navigate }) {
  const cfg = await getConfig();
  const echoId = query.get('echo');
  // Opened from My desk, Private tab: edit a private note, then keep it again or release it.
  const noteId = query.get('note') && lib.getNote(query.get('note')) ? query.get('note') : null;
  const draftId = query.get('draft') || lib.uid();
  const existing = noteId ? null : lib.getDraft(draftId);
  const fromNote = noteId ? lib.getNote(noteId) : null;
  const S = { title: '', body: '', category: '', responsesEnabled: true, allowFeature: true, capsule: false, releaseDay: '', step: 0, ...(existing || {}), ...(fromNote ? { title: fromNote.title || '', body: fromNote.body || '' } : {}) };
  const keepLock = fromNote && fromNote.openOn ? { openOn: fromNote.openOn, openedSeen: fromNote.openedSeen } : {};
  let echo = null;
  if (echoId) { try { const r = await api.get(`/api/letters/${echoId}`); if (r.letter.status === 'published') echo = r.letter; } catch { /* ignore: the letter may be gone */ } }

  const root = h('div', { class: 'container page' });
  const stage = h('div', { class: 'write' });
  const saved = h('span', { class: 'hint', 'aria-live': 'polite' }, existing ? 'Draft restored from this device.' : fromNote ? 'Opened from your private notes.' : '');
  let saveTimer;
  const autosave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(async () => {
    if (!S.title.trim() && !S.body.trim()) return;
    if (noteId) { await lib.saveNote(noteId, { ...keepLock, title: S.title.trim(), body: S.body, day: cfg.today }); saved.textContent = 'Changes kept in your private notes.'; return; }
    await lib.saveDraft(draftId, { title: S.title, body: S.body, category: S.category, responsesEnabled: S.responsesEnabled, allowFeature: S.allowFeature, capsule: S.capsule, releaseDay: S.releaseDay, echo: echoId || null });
    saved.textContent = 'Draft saved on this device only.';
  }, 1200); };

  const steps = ['Write', 'Details', 'Publish'];
  const stepper = () => h('ol', { class: 'phases', 'aria-label': 'Steps' }, steps.map((s, i) => h('li', { class: `phase ${i < S.step ? 'is-done' : ''}`, 'aria-current': i === S.step ? 'step' : null }, h('span', { class: 'phase__n' }, i < S.step ? '✓' : i + 1), h('span', { class: 'phase__label' }, s))));
  root.append(h('div', { class: 'page-head' }, h('h1', { class: 'h1' }, echo ? 'Write a letter of your own' : 'Write it down, then decide who reads it')), stage);

  const go = (n) => { S.step = n; draw(); scrollTo({ top: 0 }); stage.querySelector('h2')?.focus(); };

  function echoBanner() {
    if (!echo) return null;
    return h('div', { class: 'callout' }, h('h3', null, 'This will be an echo'), h('p', { class: 'muted' }, 'It will link back to ', h('a', { href: `/letter/${echo.id}` }, echo.title), ', but it is your own letter. The original writer is not told, and nothing is threaded.'));
  }

  // ───── step 1: the page itself ─────
  function stepWrite() {
    const title = h('input', { class: 'editor-title', maxlength: cfg.limits.titleMax, placeholder: 'A title, or leave it blank for “Untitled”', value: S.title, 'aria-label': 'Title', oninput: (e) => { S.title = e.target.value; autosave(); } });
    const body = h('textarea', { class: 'editor-body', 'aria-label': 'Your letter', placeholder: 'Dear stranger,\n\nStart anywhere. Nobody here knows who you are.', value: S.body, oninput: (e) => { S.body = e.target.value; grow(); count(); autosave(); } });
    const grow = () => { body.style.height = 'auto'; body.style.height = `${Math.max(body.scrollHeight, 360)}px`; };
    requestAnimationFrame(grow);
    body.value = S.body;
    const counter = h('span', null); const hint = h('span', null);
    const next = button({ label: 'Details', icon: 'arrow', onClick: () => { go(1); } });
    const count = () => {
      const n = [...S.body.trim()].length;
      counter.textContent = `${n.toLocaleString('en')} / ${cfg.limits.bodyMax.toLocaleString('en')}`;
      hint.textContent = n < cfg.limits.bodyMin ? `A letter needs at least ${cfg.limits.bodyMin} characters.` : '';
      next.disabled = n < cfg.limits.bodyMin || n > cfg.limits.bodyMax;
    };
    count();
    return h('div', { class: 'stack' }, stepper(), echoBanner(), promptPanel(),
      h('div', { class: 'paper on-paper' }, h('h2', { class: 'sr-only', tabindex: '-1' }, 'Write your letter'), title, body, h('div', { class: 'editor-meta' }, hint, counter)),
      h('div', { class: 'write-actions' }, h('div', { class: 'stack stack--tight' }, saved, h('div', { class: 'row' },
        button({ label: 'Keep it private', variant: 'white', size: 'sm', icon: 'lock', onClick: (e) => keepPrivate(e.currentTarget) }),
        noteId ? null : button({ label: 'Send to my future self', variant: 'white', size: 'sm', icon: 'clock', onClick: (e) => futureSelf(e.currentTarget) }),
        button({ label: 'Let it go', variant: 'quiet', size: 'sm', onClick: letGo }))), next),
      h('p', { class: 'hint' }, 'Nothing leaves this device until you publish. “Keep it private” saves it in this browser only. “Let it go” deletes it.'));
  }

  // ───── step 2: details ─────
  function stepDetails() {
    const err = h('p', { class: 'field-error', role: 'alert' });
    const cats = h('div', { class: 'cat-grid', role: 'radiogroup', 'aria-label': 'Category' }, cfg.categories.map((c) =>
      h('button', { type: 'button', role: 'radio', class: 'chip', 'aria-checked': String(S.category === c.slug), onclick: (e) => {
        S.category = c.slug; cats.querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-checked', String(b === e.currentTarget))); err.textContent = ''; autosave(); } }, c.label)));
    const sw = (key, strong, span, on) => { const i = h('input', { type: 'checkbox', checked: S[key], onchange: (e) => { S[key] = e.target.checked; autosave(); on?.(); } }); return h('label', { class: 'switch' }, i, h('span', { class: 'switch__track' }), h('span', { class: 'switch__text' }, h('strong', null, strong), h('span', null, span))); };
    const min = addDays(cfg.today, 1); const max = addDays(cfg.today, cfg.limits.capsuleMaxYears * 365);
    const date = h('input', { class: 'input', type: 'date', min, max, value: S.releaseDay, 'aria-label': 'Open on', oninput: (e) => { S.releaseDay = e.target.value; autosave(); } });
    const picks = [['In a week', 7], ['In a month', 30], ['In 6 months', 182], ['In a year', 365], [`In ${cfg.limits.capsuleMaxYears} years`, cfg.limits.capsuleMaxYears * 365]]
      .map(([label, n]) => h('button', { type: 'button', class: 'chip', onclick: () => { S.releaseDay = addDays(cfg.today, n); date.value = S.releaseDay; autosave(); } }, label));
    const capBox = h('div', { class: 'field' }, h('label', null, 'Open on'), h('div', { class: 'cat-grid' }, picks), date,
      h('p', { class: 'hint' }, 'A capsule is hidden, not encrypted. The site holds the text and releases it on that date. Anyone who runs the server could read it earlier. Moderators would only see it if someone reported it.'),
      h('p', { class: 'hint' }, 'Nobody can promise a small site will still be here in five years, and we have no way to contact you when it opens. A copy of your text stays in My desk on this device, and you can download a calendar reminder after you seal it.'));
    capBox.hidden = !S.capsule;
    const capSw = sw('capsule', 'Make it a time capsule', 'It appears for readers on a date you choose, up to 5 years away.', () => { capBox.hidden = !S.capsule; });
    const next = button({ label: 'Preview', icon: 'arrow', onClick: () => {
      if (!S.category) { err.textContent = 'Please choose a category. “Other” is fine.'; return; }
      if (S.capsule && !(S.releaseDay > cfg.today)) { err.textContent = 'Pick a future date for the time capsule.'; return; }
      go(2); } });
    return h('div', { class: 'stack' }, stepper(),
      h('div', { class: 'paper on-paper stack' }, h('h2', { class: 'h2', tabindex: '-1' }, 'A few details'),
        h('div', { class: 'field' }, h('label', null, 'What’s it closest to?'), cats, err),
        h('div', { class: 'stack' },
          sw('responsesEnabled', 'Let people respond', 'They can leave a short kind note. You can switch this off later.'),
          sw('allowFeature', 'Let it be featured', 'It may appear as the letter of the day or on a shelf. Letters about hard things are never featured.'),
          capSw, capBox)),
      h('div', { class: 'write-actions' }, button({ label: 'Back', variant: 'ghost', onClick: () => go(0) }), next));
  }

  // ───── step 3: preview + honest explainer ─────
  function stepPublish() {
    const err = h('p', { class: 'field-error', role: 'alert' });
    const pub = button({ label: S.capsule ? 'Seal and publish' : 'Publish', size: 'lg', icon: 'arrow', onClick: () => publish(pub, err) });
    const title = S.title.trim() || 'Untitled';
    const li = (ic, t) => h('li', null, icon(ic, { size: 20 }), h('span', null, t));
    return h('div', { class: 'stack' }, stepper(),
      h('div', { class: 'paper on-paper' }, h('h2', { class: 'sr-only', tabindex: '-1' }, 'Preview'),
        h('div', { class: 'letter-meta' }, pill(catLabel(cfg, S.category), 'pill--accent'), S.capsule ? h('span', { class: 'pill' }, `Sealed until ${fmtDay(S.releaseDay)}`) : null, echo ? h('span', { class: 'pill' }, 'Echo') : null),
        h('h3', { class: 'letter-title' }, title), h('div', { class: 'letter-body pad-top' }, paragraphs(S.body.trim())), h('p', { class: 'letter-end' }, 'A stranger')),
      h('div', { class: 'panel panel--soft stack' }, h('h3', { class: 'h3' }, 'Before you publish'),
        h('ul', { class: 'explain' },
          li('eye', 'It will be public, so anyone can read it. We ask search engines not to index it, but we cannot make them.'),
          li('shield', 'We do not ask who you are, and we do not store your IP address. Abuse limits use a scrambled code that changes every day.'),
          li('key', 'A private key stays on this device, so only you can delete the letter. If you lose the device and never turned on backup, you will not be able to delete it yourself.'),
          li('flag', 'Anyone can report it. A person reviews every report and can remove the letter.'),
          li('clock', S.capsule ? 'It is a time capsule. Readers cannot see it until the date, but it is not encrypted and the site can read it.' : 'You can delete it at any time. Copies that readers made, and screenshots, cannot be recalled.'))),
      err,
      h('div', { class: 'write-actions' }, h('div', { class: 'row' }, button({ label: 'Back', variant: 'ghost', onClick: () => go(1) }), button({ label: 'Keep it private instead', variant: 'white', icon: 'lock', onClick: (e) => keepPrivate(e.currentTarget) })), pub));
  }

  // ───── an optional prompt, only here on the writing page ─────
  function promptPanel() {
    let cur = { index: indexForDay(cfg.today), text: promptForDay(cfg.today) };
    const line = h('p', { class: 'prompt__text' }, cur.text);
    const another = button({ label: 'Another one', size: 'sm', variant: 'quiet', icon: 'shuffle', onClick: () => { cur = anotherPrompt(cur.index); line.textContent = cur.text; } });
    const earlier = h('ul', { class: 'prompt__archive' }, archive(cfg.today, 15).slice(1).map((a) => h('li', null, h('span', { class: 'hint' }, `${fmtDay(a.day)} `), a.text)));
    return h('details', { class: 'prompt' },
      h('summary', null, 'Need a way in? Try a prompt'),
      line, h('div', { class: 'row' }, another),
      h('details', { class: 'prompt__more' }, h('summary', null, 'Earlier prompts'), earlier),
      h('p', { class: 'hint' }, 'You can ignore this. The prompt comes from today’s date alone, and nothing records which one you looked at or used.'));
  }

  // ───── keeping it private / letting it go ─────
  async function futureSelf(btn) {
    const text = S.body.trim();
    if (!text) { toast('Write something first.', 'error'); return; }
    let day = addDays(cfg.today, 30);
    const date = h('input', { class: 'input', type: 'date', id: 'fs-date', min: addDays(cfg.today, 1), max: addDays(cfg.today, 3650), value: day, oninput: (e) => { day = e.target.value; } });
    const chips = [['In a month', 30], ['In 6 months', 182], ['In a year', 365]].map(([l, n]) =>
      h('button', { type: 'button', class: 'chip', onclick: () => { day = addDays(cfg.today, n); date.value = day; } }, l));
    const go = await modal({
      title: 'Send this to your future self',
      body: h('div', { class: 'stack' },
        h('p', { class: 'muted' }, 'It stays on this device. Nobody can read it, including us. This app hides it until the date, but the lock lives only in this app, so it is a nudge to wait and not a safe.'),
        h('div', { class: 'row' }, chips),
        h('div', { class: 'field' }, h('label', { for: 'fs-date' }, 'Open on'), date)),
      actions: [{ label: 'Cancel', variant: 'ghost', value: false }, { label: 'Seal it', value: true }],
    });
    if (!go) return;
    if (!(day > cfg.today)) { toast('Pick a day after today.', 'error'); return; }
    setBusy(btn, true, 'Sealing');
    clearTimeout(saveTimer);
    try {
      await lib.saveNote(lib.uid(), { title: S.title.trim() || 'A letter to myself', body: text, day: cfg.today, openOn: day });
      await lib.deleteDraft(draftId);
      doneKept();
    } catch { toast('That could not be saved on this device.', 'error'); setBusy(btn, false); }
  }
  async function keepPrivate(btn) {
    const text = S.body.trim();
    if (!text) { toast('Write something first.', 'error'); return; }
    setBusy(btn, true, 'Keeping');
    clearTimeout(saveTimer);
    try {
      await lib.saveNote(noteId || lib.uid(), { ...keepLock, title: S.title.trim() || 'Untitled', body: text, day: cfg.today });
      await lib.deleteDraft(draftId);
      doneKept();
    } catch { toast('That could not be saved on this device.', 'error'); setBusy(btn, false); }
  }
  async function letGo() {
    const ok = await confirmDialog({ title: 'Let this go?', text: 'It will be deleted from this device. Nothing was ever sent anywhere, so it is gone for good.', confirm: 'Let it go', danger: true });
    if (!ok) return;
    clearTimeout(saveTimer);
    if (noteId) await lib.deleteNote(noteId); else await lib.deleteDraft(draftId);
    toast('Let go.');
    navigate('/');
  }

  function doneKept() {
    clear(root);
    root.append(h('div', { class: 'write' }, h('div', { class: 'panel panel--soft done' },
      h('h1', { class: 'h1' }, 'Kept, just for you'), h('p', null, 'Nothing has left this device. You can release it later, or never.'),
      h('ul', { class: 'explain' },
        h('li', null, icon('lock', { size: 20 }), h('span', null, 'It is saved in this browser, under My desk, Private. Anyone who can open this browser on this device could read it.')),
        h('li', null, icon('shield', { size: 20 }), h('span', null, lib.state().backup.on ? 'Your encrypted backup is on, so an encrypted copy syncs too. We cannot read it.' : 'It is not backed up. Clearing this browser’s data will delete it unless you turn on encrypted backup.'))),
      h('div', { class: 'row' }, button({ label: 'See it in Private', href: '/me?tab=private', icon: 'arrow' }), button({ label: 'Write another', href: '/write', variant: 'ghost' })))));
    document.title = 'Kept | Dear Stranger'; scrollTo({ top: 0 });
    enter(root, (g) => g.from('.done > *', { y: 12, opacity: 0, duration: 0.5, ease: 'power3.out', stagger: 0.07 }));
  }

  async function publish(btn, err) {
    err.textContent = ''; setBusy(btn, true, 'Publishing');
    const { key, token } = await lib.beginWrite({ title: S.title.trim() || 'Untitled', category: S.category, body: S.body.trim() });
    try {
      const r = await api.withPow('/api/letters', {
        title: S.title.trim() || 'Untitled', body: S.body.trim(), category: S.category, authorToken: token,
        responsesEnabled: S.responsesEnabled, allowFeature: S.allowFeature, echoOf: echo?.id || undefined, releaseDay: S.capsule ? S.releaseDay : undefined,
      });
      await lib.finishWrite(key, { id: r.id, ref: r.ref, status: r.status, releaseDay: r.releaseDay, day: cfg.today });
      await lib.deleteDraft(draftId);
      if (noteId) await lib.deleteNote(noteId);
      clearTimeout(saveTimer);
      done(r);
    } catch (e) {
      if (e instanceof ApiError && e.status > 0) await lib.abandonWrite(key);   // the server definitely refused it
      err.textContent = e.status === 0 ? 'We could not confirm that it was sent. It is listed under “Unconfirmed” in My desk. Check your connection and try again.' : e.message;
      setBusy(btn, false);
    }
  }

  function copyText(r) {
    const title = S.title.trim() || 'Untitled';
    return `${title}\n\n${S.body.trim()}\n\n---\nReference: ${r.ref}\n${r.status === 'sealed' ? `Opens on ${r.releaseDay}\n` : ''}Written on Dear Stranger. Keep this reference number if you ever need to report or ask about the letter.\n`;
  }

  function done(r) {
    clear(root);
    const lines = { published: ['Your letter is out in the world', 'Someone will find it.'], held: ['We are taking a quick look first', r.message], sealed: ['Sealed', r.message] }[r.status];
    const findAgain = h('div', { class: 'callout stack stack--tight' }, h('h3', null, 'How to find it again'),
      h('p', { class: 'muted' }, 'It is listed under My desk on this device. There is no account, so that list is the only way back to it. Your reference number is below, and a copy of the text is yours to keep.'),
      h('div', { class: 'row' },
        button({ label: 'Download a copy', variant: 'white', size: 'sm', icon: 'download', onClick: () => download(new Blob([copyText(r)], { type: 'text/plain' }), `letter-${r.ref}.txt`) }),
        button({ label: 'Turn on backup', variant: 'ghost', size: 'sm', icon: 'key', href: '/me?tab=backup' })),
      h('p', { class: 'hint' }, 'Backup stores an encrypted copy of your list so a new device can restore it with your recovery key. We cannot read it.'));
    root.append(h('div', { class: 'write' }, h('div', { class: `panel ${r.status === 'held' ? 'panel--warn' : 'panel--soft'} done` },
      h('h1', { class: 'h1' }, lines[0]), h('p', null, lines[1]),
      h('div', null, h('h2', { class: 'h3' }, 'Reference number'), h('p', { class: 'refno' }, r.ref)),
      r.status === 'sealed'
        ? h('div', { class: 'callout stack stack--tight' }, h('h3', null, 'Do not lose the date'),
          h('p', { class: 'muted' }, `It opens on ${fmtDay(r.releaseDay)}. We have no email or any other way to reach you, so nothing will remind you. A calendar reminder is the reliable way.`),
          button({ label: 'Download a reminder', variant: 'white', size: 'sm', icon: 'clock', onClick: () => download(new Blob([capsuleIcs({ day: r.releaseDay, origin: location.origin, uid: lib.uid() })], { type: 'text/calendar' }), 'dear-stranger-capsule-reminder.ics') }),
          h('p', { class: 'hint' }, 'The reminder says only that a letter opens that day, with no title, text or link. Your calendar app may sync it to its provider.'))
        : h('div', { class: 'callout stack stack--tight' }, h('h3', null, 'What to expect'),
          h('p', { class: 'muted' }, 'Some letters get a kind note. Many are read quietly by someone who needed them. You will see a private reader count on your letter and in My desk. It can take days to start, and nobody is told who you are.')),
      findAgain,
      h('div', { class: 'row' }, r.status === 'published' ? button({ label: 'See your letter', href: `/letter/${r.id}`, icon: 'arrow' }) : null, button({ label: 'My desk', href: '/me', variant: 'white' }), button({ label: 'Write another', href: '/write', variant: 'ghost' }))),
      r.care ? h('div', { class: 'pad-top' }, supportNote(cfg)) : null));
    document.title = 'Sent | Dear Stranger'; scrollTo({ top: 0 });
    enter(root, (g) => g.from('.done > *', { y: 12, opacity: 0, duration: 0.5, ease: 'power3.out', stagger: 0.07 }));
  }

  function draw() { clear(stage).append([stepWrite, stepDetails, stepPublish][S.step]()); }
  if (S.step > 0 && !(S.body.trim().length >= cfg.limits.bodyMin)) S.step = 0;
  draw();
  return { title: 'Write a letter', calm: true, node: root };
}
