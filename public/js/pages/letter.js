import { h, add, button, pill, exampleTag, fmtDay, icon, paragraphs, toast, modal, confirmDialog, setBusy, clear, skeletonLetter, download } from '../ui.js';
import { capsuleIcs } from '../ics.js';
import { api, getConfig, ApiError } from '../api.js';
import { newAnonToken } from '../crypto.js';
import * as lib from '../library.js';
import { catLabel, supportNote } from './shared.js';

// Letters already counted in this tab. Memory only: nothing about what you read is written down anywhere.
const counted = new Set();

/** After a reader has actually stayed with a letter, tell the server once. It adds 1 to a counter and keeps nothing else. */
function trackRead(id, words, anchor) {
  if (counted.has(id)) return;
  const need = Math.min(40, Math.max(8, Math.round(words / 4)));   // about 240 words a minute, at least 8 s
  let seen = 0;
  const iv = setInterval(() => {
    if (!anchor.isConnected || location.pathname !== `/letter/${id}`) { clearInterval(iv); return; }
    if (document.visibilityState === 'visible') seen += 1;
    if (seen >= need) { clearInterval(iv); counted.add(id); api.post(`/api/letters/${id}/read`, {}).catch(() => {}); }
  }, 1000);
}

export default async function render({ params, navigate }) {
  const cfg = await getConfig();
  const id = params.id;
  const tok = lib.tokenFor(id);
  const { letter: L, responses } = await api.get(`/api/letters/${id}`, tok ? { headers: { 'x-author-token': tok } } : {});
  const mine = L.mine;

  // ───── letter ─────
  const saveBtn = button({ label: lib.isSaved(id) ? 'Saved' : 'Save', variant: 'quiet', size: 'sm', icon: 'bookmark', onClick: async () => {
    await lib.toggleSaved(id); paintSave(); toast(lib.isSaved(id) ? 'Saved to your private library, on this device.' : 'Removed from your library.');
  } });
  const paintSave = () => { saveBtn.setAttribute('aria-pressed', String(lib.isSaved(id))); saveBtn.lastChild.textContent = lib.isSaved(id) ? 'Saved' : 'Save'; };
  paintSave();

  const status = mine && L.status === 'held' ? h('div', { class: 'callout' }, h('h3', null, 'Waiting for a person to look'), h('p', { class: 'muted' }, 'Only you can see this right now. If it’s fine, it will appear for everyone.'))
    : mine && L.status === 'sealed' ? h('div', { class: 'callout' }, h('h3', null, 'Sealed until ', fmtDay(L.releaseDay)), h('p', { class: 'muted' }, 'Only you can see it until then. It opens by itself on that date.')) : null;

  const echoFrom = L.echoOf ? h('div', { class: 'echo-from' }, icon('echo'), L.echoOf.state === 'ok'
    ? ['This is an echo of ', h('a', { href: `/letter/${L.echoOf.id}` }, L.echoOf.title)]
    : `This is an echo of a letter that has since been removed (${L.echoOf.ref}).`) : null;

  const paper = h('article', { class: 'paper on-paper', 'aria-labelledby': 'lt' },
    h('div', { class: 'letter-meta' }, pill(catLabel(cfg, L.category), 'pill--accent'), h('span', { class: 'pill' }, fmtDay(L.day)), h('span', { class: 'pill' }, `${L.words} words`), L.example && cfg.exampleLabels ? exampleTag() : null, h('span', { class: 'pill mono', title: 'A reference number you can quote if you report this' }, L.ref)),
    echoFrom, status,
    h('h1', { class: 'letter-title', id: 'lt' }, L.title),
    h('div', { class: 'letter-body pad-top' }, paragraphs(L.body)),
    h('p', { class: 'letter-end' }, 'A stranger'),
    h('div', { class: 'letter-actions' },
      saveBtn,
      L.status === 'published' ? button({ label: 'Write something inspired by this', href: `/write?echo=${id}`, variant: 'quiet', size: 'sm', icon: 'echo' }) : null,
      button({ label: 'Another letter', variant: 'quiet', size: 'sm', icon: 'shuffle', onClick: async (e) => { const b = e.currentTarget; setBusy(b, true, 'Looking'); try { const r = await api.get(`/api/letters/random?exclude=${id}`); if (r.id) navigate(`/letter/${r.id}`); else toast('That’s the only letter so far.'); } catch (er) { toast(er.message, 'error'); } finally { setBusy(b, false); } } }),
      !mine && L.status === 'published' ? button({ label: 'Report', variant: 'quiet', size: 'sm', icon: 'flag', onClick: () => reportDialog(cfg, 'letter', id) }) : null));

  const care = L.care ? supportNote(cfg) : null;
  const explain = L.status === 'published' ? h('p', { class: 'hint' }, 'A response is a few kind words left under a letter. An echo is a letter of your own, written because this one stayed with you.') : null;

  // ───── author controls ─────
  const entry = lib.library().written[id];
  const own = mine ? ownerPanel(L, id, navigate, { seen: entry && !entry.del ? (entry.seenReads ?? 0) : 0, cfg }) : null;
  if (mine && L.status === 'published') lib.markSeen(id, { seenReads: L.reads ?? 0, seenResponses: responses.length, seenEchoes: L.echoes ?? 0, ...(L.releaseDay || entry?.releaseDay ? { openedSeen: true } : {}) }).catch(() => {});

  // ───── responses ─────
  const resp = L.status === 'published' ? responsesSection(cfg, L, responses, mine, id) : null;

  // ───── echoes ─────
  const chain = L.inChain ? h('section', { class: 'stack' }, h('h2', { class: 'h2' }, 'Echoes'), h('p', { class: 'muted' }, 'Letters written because of each other. Each one stands on its own.')) : null;
  if (chain) {
    const box = h('div', { class: 'chain', 'aria-busy': 'true' }); chain.append(box);
    api.get(`/api/letters/${id}/echoes`).then((r) => {
      box.removeAttribute('aria-busy');
      r.items.forEach((i) => box.append(h(i.current ? 'div' : 'a', { class: 'chain__item', href: i.current ? null : `/letter/${i.id}`, 'aria-current': i.current ? 'true' : null },
        h('span', { class: 'chain__dot' }), h('span', null, h('span', { class: 'chain__title' }, i.title), i.current ? '  (you are here)' : ''))));
    }).catch(() => box.append(h('p', { class: 'muted' }, 'Couldn’t load the echoes just now.')));
  }

  if (!mine && L.status === 'published') trackRead(id, L.words, paper);

  return { title: L.title, calm: true, node: h('div', { class: 'container page' }, h('div', { class: 'reading' },
    h('a', { href: '/discover', class: 'muted' }, '← All letters'), paper, explain, care, own, resp, chain)),
    motion(g) { g.from('.paper', { y: 12, opacity: 0, duration: 0.6, ease: 'power3.out' }); } };
}

// ───────────────────────── helpers ─────────────────────────
function ownerPanel(L, id, navigate, { seen = 0, cfg } = {}) {
  const toggle = h('input', { type: 'checkbox', checked: L.responsesEnabled, onchange: async (e) => {
    try { await api.patch(`/api/letters/${id}`, { responsesEnabled: e.target.checked }, { headers: { 'x-author-token': lib.tokenFor(id) } }); toast(e.target.checked ? 'People can respond again.' : 'Responses are off.'); }
    catch (er) { e.target.checked = !e.target.checked; toast(er.message, 'error'); }
  } });
  const del = button({ label: 'Delete this letter', variant: 'orange', size: 'sm', icon: 'trash', onClick: async () => {
    const ok = await confirmDialog({ title: 'Delete this letter?', text: 'It will be erased from the site for everyone, along with its responses. This can’t be undone. Anyone who already read it may remember it, and screenshots can’t be recalled.', confirm: 'Delete it', danger: true });
    if (!ok) return;
    try { await api.del(`/api/letters/${id}`, { headers: { 'x-author-token': lib.tokenFor(id) } }); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) { toast(e.message, 'error'); return; } }
    await lib.forgetWritten(id); toast('Deleted.'); navigate('/me');
  } });
  const reads = L.status === 'published' ? readsBlock(L.reads ?? 0, seen) : null;
  const remind = L.status === 'sealed' && L.releaseDay ? h('div', null, button({ label: 'Add a calendar reminder', variant: 'white', size: 'sm', icon: 'clock', onClick: () => download(new Blob([capsuleIcs({ day: L.releaseDay, origin: location.origin, uid: lib.uid() })], { type: 'text/calendar' }), 'dear-stranger-capsule-reminder.ics') }), h('p', { class: 'hint' }, 'It only says that a letter opens that day. No title, no text, no link to it. Your calendar app may sync it to its own provider.')) : null;
  return h('section', { class: 'panel panel--soft stack' },
    h('h2', { class: 'h3' }, 'This is your letter'),
    reads, remind,
    h('p', { class: 'muted' }, 'You can see these controls because this device holds the key you wrote it with. Nobody else can edit or delete it for you, and that includes the people who run the site.'),
    h('label', { class: 'switch' }, toggle, h('span', { class: 'switch__track' }), h('span', { class: 'switch__text' }, h('strong', null, 'Allow responses'), h('span', null, 'Turn this off to stop new responses. The ones already here stay until you remove them.'))),
    h('div', null, del));
}

export function readsBlock(n, seen) {
  const fresh = n - seen;
  return h('div', { class: 'reads', 'aria-live': 'polite' },
    n === 0
      ? [h('p', { class: 'reads__n' }, 'Nobody has read it yet.'), h('p', { class: 'muted' }, 'That’s normal at first. Letters are found slowly, and a letter can matter to someone days after it’s written.')]
      : [h('p', { class: 'reads__n' }, `Read by about ${n.toLocaleString('en')} ${n === 1 ? 'person' : 'people'}`, fresh > 0 && seen > 0 ? h('span', { class: 'pill pill--yellow' }, `+${fresh} since you last looked`) : null),
        h('p', { class: 'muted' }, 'Strangers who stayed long enough to read it. Not a like, and only you can see it.')],
    h('p', { class: 'hint' }, 'A rough count. Nobody is identified and we keep no list of who read what. Someone who reloads can be counted twice, and visits you send yourself count too.'));
}

function responsesSection(cfg, L, responses, mine, id) {
  const list = h('div', { class: 'stack' });
  const root = h('section', { class: 'panel on-paper paper stack', 'aria-labelledby': 'rh' });
  const addItem = (r) => {
    const rmine = lib.responseTokenFor(r.id);
    const item = h('div', { class: `response ${r.kind === 'quick' ? 'response--quick' : ''}` },
      r.kind === 'quick' ? r.body : h('p', null, r.body),
      h('div', { class: 'response__meta' }, h('span', null, fmtDay(r.day)), r.example && cfg.exampleLabels ? exampleTag() : null,
        rmine || mine ? h('button', { class: 'btn btn--quiet btn--sm', type: 'button', onclick: async () => {
          const ok = await confirmDialog({ title: 'Remove this response?', text: rmine ? 'It will be erased for everyone.' : 'As the letter’s author you can remove any response. It will be erased for everyone.', confirm: 'Remove', danger: true });
          if (!ok) return;
          try { await api.del(`/api/responses/${r.id}`, { headers: { 'x-author-token': rmine || lib.tokenFor(id) } }); await lib.forgetResponse(r.id); item.remove(); toast('Removed.'); } catch (e) { toast(e.message, 'error'); }
        } }, 'Remove') : h('button', { class: 'btn btn--quiet btn--sm', type: 'button', onclick: () => reportDialog(cfg, 'response', r.id) }, 'Report')));
    list.append(item);
  };
  responses.forEach(addItem);

  if (!L.responsesEnabled) {
    root.append(h('h2', { class: 'h3', id: 'rh' }, 'Responses are off'), h('p', { class: 'muted' }, 'The writer turned responses off. You can still write a letter of your own because of this one.'));
    return root;
  }

  async function send(kind, body, btn, after) {
    if (btn) setBusy(btn, true, 'Sending');
    try {
      const token = newAnonToken();
      const r = await api.withPow(`/api/letters/${id}/responses`, { kind, body, authorToken: token });
      await lib.noteResponse(r.id, { letterId: id, token, text: body });
      if (r.status === 'published') addItem({ id: r.id, kind, body, day: cfg.today });
      toast(r.message, r.status === 'held' ? '' : 'ok');
      after?.(r);
    } catch (e) { toast(e.message, 'error'); } finally { if (btn) setBusy(btn, false); }
  }

  const quick = h('div', { class: 'quick-row', role: 'group', 'aria-label': 'Quick responses' },
    cfg.quickResponses.map((t) => { const b = button({ label: t, variant: 'white', size: 'sm', onClick: () => send('quick', t, b) }); return b; }));
  const ta = h('textarea', { class: 'textarea', rows: 3, maxlength: cfg.limits.responseMax, placeholder: 'Or write a few kind words (optional)', 'aria-label': 'Write a response' });
  const sendBtn = button({ label: 'Send', icon: 'arrow', onClick: () => { const v = ta.value.trim(); if ([...v].length < 2) { toast('Write at least a couple of characters.', 'error'); return; } send('text', v, sendBtn, () => { ta.value = ''; }); } });

  add(root, h('h2', { class: 'h3', id: 'rh' }, mine ? 'Responses to your letter' : 'Leave something kind'),
    mine ? null : [h('p', { class: 'muted' }, 'Responses are short and public. They can’t be liked or replied to, and they aren’t linked to who you are.'), quick, h('div', { class: 'field' }, ta, h('div', { class: 'row' }, sendBtn, h('span', { class: 'hint' }, 'Please leave out personal details, and skip advice nobody asked for.')))],
    list, responses.length || !mine ? null : h('p', { class: 'muted' }, 'Nothing yet.'));
  return root;
}

export async function reportDialog(cfg, type, id) {
  let reason = '';
  const note = h('textarea', { class: 'textarea', rows: 2, maxlength: 300, placeholder: 'An optional note for the reviewer. Please leave out personal details about yourself.' });
  const err = h('p', { class: 'field-error', role: 'alert' });
  const body = h('div', { class: 'stack' }, h('p', { class: 'muted' }, 'Reports are anonymous. We do not record who sent them, and a person reads each one.'),
    h('div', { class: 'stack', role: 'radiogroup', 'aria-label': 'Reason' }, cfg.reportReasons.map((r) => h('label', { class: 'switch' }, h('input', { type: 'radio', name: 'reason', value: r.value, onchange: () => { reason = r.value; err.textContent = ''; } }), h('span', { class: 'switch__track' }), h('span', { class: 'switch__text' }, h('strong', null, r.label))))), note, err);
  const dlg = document.createElement('dialog');
  dlg.className = 'modal'; dlg.setAttribute('aria-label', 'Report');
  const inner = h('div', { class: 'modal__in' }, h('h2', { class: 'h2' }, 'Report this'), body);
  const send = button({ label: 'Send report', variant: 'orange', onClick: async () => {
    if (!reason) { err.textContent = 'Please choose a reason.'; return; }
    setBusy(send, true, 'Sending');
    try { const r = await api.withPow('/api/reports', { targetType: type, targetId: id, reason, note: note.value.trim() }); toast(r.message, 'ok'); dlg.close(); dlg.remove(); }
    catch (e) { err.textContent = e.message; setBusy(send, false); }
  } });
  inner.append(h('div', { class: 'modal__actions' }, button({ label: 'Cancel', variant: 'ghost', onClick: () => { dlg.close(); dlg.remove(); } }), send));
  dlg.append(inner); dlg.addEventListener('cancel', () => dlg.remove());
  document.body.append(dlg); dlg.showModal();
}
