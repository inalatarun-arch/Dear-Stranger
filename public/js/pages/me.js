import { h, add, clear, button, pill, icon, fmtDay, toast, setBusy, confirmDialog, emptyState, exampleTag, download, daysBetween, paragraphs } from '../ui.js';
import { capsuleIcs, reminderIcs } from '../ics.js';
import { readsBlock } from './letter.js';
import { api, getConfig, ApiError } from '../api.js';
import * as lib from '../library.js';
import { letterCard, catLabel } from './shared.js';

const TABS = [['written', 'Written'], ['saved', 'Saved'], ['responses', 'Responses'], ['private', 'Private'], ['drafts', 'Drafts'], ['backup', 'Backup & device']];

export default async function render({ query, navigate }) {
  const cfg = await getConfig();
  const tab = TABS.some(([k]) => k === query.get('tab')) ? query.get('tab') : 'written';
  const body = h('div', { class: 'stack', id: 'tabpanel' });
  const root = h('div', { class: 'container page' });

  const postbox = h('section', { class: 'panel stack postbox', 'aria-labelledby': 'pb-h' });
  const c = lib.counts();
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Library sections' }, TABS.map(([k, label]) =>
    h('a', { class: 'tab', role: 'tab', href: `/me?tab=${k}`, 'aria-selected': String(k === tab) }, label, c[k] != null ? ` ${c[k]}` : '')));

  add(root,
    h('div', { class: 'page-head' }, h('h1', { class: 'h1' }, 'My desk'),
      h('p', { class: 'lead' }, 'Your letters, saved letters, responses, private notes and drafts. This list lives on this device. It is not an account, and we cannot see it.')),
    !lib.isPersistent() ? h('div', { class: 'warn' }, 'Your browser is not letting Dear Stranger keep anything on this device, so this will vanish when you close the tab.') : null,
    postbox, tabs, h('div', { class: 'pad-top' }, body));
  fillPostbox(postbox, cfg);

  const view = { written, saved, responses, private: privateNotes, drafts, backup }[tab];
  const rerender = () => view(body, cfg, navigate, rerender);
  rerender();
  const off = lib.onChange(() => { if (!document.contains(body)) { off(); return; } rerender(); });
  return { title: 'My desk', node: root, motion(g) { g.from('.page-head, .tabs', { y: 12, opacity: 0, duration: 0.5, ease: 'power3.out', stagger: 0.08 }); } };
}

// ───── Postbox: what is new since you last looked ─────
// Counts only. We ask the server how many responses and echoes each of your letters has, using that
// letter's own token, and compare with the counts this device saw last time. Nothing is pushed, and
// nothing about who responded exists to be shown.
async function fillPostbox(box, cfg) {
  await new Promise((r) => setTimeout(r, 0)); // let the router attach the page first
  const rows = lib.live(lib.library().written).filter((r) => !r.pending);
  const notes = lib.live(lib.library().notes);
  const ready = notes.filter((n) => n.openOn && n.openOn <= cfg.today && !n.openedSeen);
  const items = [];
  const sts = await Promise.all(rows.sort((a, b) => b.at - a.at).slice(0, 30).map(async (r) => [r, await statusOf(r)]));
  for (const [r, st] of sts) {
    if (!st || st.gone) continue;
    const newResp = Math.max(0, (st.responses ?? 0) - (r.seenResponses ?? 0));
    const newEchoes = Math.max(0, (st.echoes ?? 0) - (r.seenEchoes ?? 0));
    const opened = st.status === 'published' && r.releaseDay && !r.openedSeen;
    if (newResp || newEchoes || opened) items.push({ r, newResp, newEchoes, opened });
  }
  if (!document.contains(box)) return;
  clear(box);
  const noun = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  add(box, h('h2', { class: 'h3', id: 'pb-h' }, 'Postbox'),
    items.length || ready.length
      ? h('ul', { class: 'postbox__list' }, [
        ...items.map(({ r, newResp, newEchoes, opened }) => h('li', null,
          h('a', { href: `/letter/${r.id}` }, r.title || 'Untitled'),
          h('span', { class: 'muted' }, ` ${[opened ? 'opened today' : '', newResp ? noun(newResp, 'new response', 'new responses') : '', newEchoes ? noun(newEchoes, 'new echo', 'new echoes') : ''].filter(Boolean).join(', ')}`))),
        ...ready.map((n) => h('li', null, h('a', { href: '/me?tab=private' }, n.title || 'A letter to yourself'), h('span', { class: 'muted' }, ' is ready to open')))])
      : h('p', { class: 'muted' }, rows.length || notes.length ? 'Nothing new since you last looked.' : 'When someone answers one of your letters, or a capsule opens, it shows up here.'),
    h('div', { class: 'row' },
      button({ label: 'Remind me weekly', size: 'sm', variant: 'quiet', icon: 'clock', onClick: () => remind('week', cfg) }),
      button({ label: 'Remind me monthly', size: 'sm', variant: 'quiet', icon: 'clock', onClick: () => remind('month', cfg) })),
    h('p', { class: 'hint' }, 'A reminder is a calendar file made on this device. It says nothing about you or your letters, ends by itself, and we never see it. We send no emails or notifications.'));
}
const remind = (every, cfg) => {
  const start = new Date(Date.parse(`${cfg.today}T00:00:00Z`) + (every === 'week' ? 7 : 30) * 86400_000).toISOString().slice(0, 10);
  download(new Blob([reminderIcs({ every, start, origin: location.origin, uid: lib.uid() })], { type: 'text/calendar' }), `dear-stranger-${every}ly-reminder.ics`);
};

const item = (...kids) => h('div', { class: 'my-item' }, ...kids);

// Short-lived, in memory only: how each of your letters is doing, so switching tabs doesn't refetch every time.
const statusCache = new Map();
async function statusOf(r) {
  const hit = statusCache.get(r.id);
  if (hit && Date.now() - hit.t < 20_000) return hit.v;
  let v;
  try { v = await api.get(`/api/letters/${r.id}/status`, { headers: { 'x-author-token': r.token } }); }
  catch (e) { v = e instanceof ApiError && e.status === 404 ? { gone: true } : null; }
  statusCache.set(r.id, { t: Date.now(), v });
  return v;
}

function written(body, cfg, navigate, rerender) {
  clear(body);
  const all = lib.live(lib.library().written);
  if (!all.length) return body.append(emptyState({ title: 'You have not written anything here yet', text: 'Letters you publish from this device show up here, so you can find and delete them later.', action: button({ label: 'Write a letter', href: '/write', icon: 'pen' }) }));
  const upcoming = (r) => !r.pending && r.status === 'sealed' && r.releaseDay && daysBetween(cfg.today, r.releaseDay) > 0;
  const rows = all.sort((a, b) => (upcoming(a) === upcoming(b) ? (upcoming(a) ? a.releaseDay.localeCompare(b.releaseDay) : b.at - a.at) : upcoming(a) ? -1 : 1));
  const banner = h('div', { class: 'stack' });
  body.append(banner, h('div', { class: 'my-list' }, rows.map((r) => {
    if (r.pending) return item(h('div', { class: 'my-item__top' }, pill('Unconfirmed'), h('span', { class: 'my-item__title' }, r.title)),
      h('p', { class: 'muted' }, 'This was being sent when the connection dropped, so we cannot tell whether it arrived. If you can find it under Read, it did.'),
      h('div', { class: 'my-item__actions' }, button({ label: 'Discard this entry', variant: 'ghost', size: 'sm', onClick: async () => { await lib.abandonWrite(r.id); } })));
    const state = pill('Checking', 'pill--accent');
    const extra = h('div', { class: 'stack stack--tight' });
    const days = r.releaseDay ? daysBetween(cfg.today, r.releaseDay) : 0;
    const paint = (st) => {
      const gone = st && st.gone;
      const status = st && !gone ? st.status : r.status;
      state.className = `pill ${status === 'published' ? 'pill--accent' : ''}`;
      clear(extra);
      if (gone) { state.textContent = 'Gone from the site'; add(extra, h('p', { class: 'hint' }, 'This letter is no longer on the site. A moderator may have removed it, or it was deleted.')); return; }
      if (status === 'held') state.textContent = 'In review';
      else if (status === 'sealed') {
        state.textContent = days > 0 ? `Sealed, opens in ${days} ${days === 1 ? 'day' : 'days'}` : `Sealed until ${fmtDay(r.releaseDay)}`;
        add(extra, h('p', { class: 'hint' }, `Time capsule. It opens on ${fmtDay(r.releaseDay)}.`),
          button({ label: 'Add a calendar reminder', size: 'sm', variant: 'quiet', icon: 'clock', onClick: () => download(new Blob([capsuleIcs({ day: r.releaseDay, origin: location.origin, uid: lib.uid() })], { type: 'text/calendar' }), 'dear-stranger-capsule-reminder.ics') }));
      } else {
        state.textContent = r.releaseDay ? `Opened ${fmtDay(r.releaseDay)}` : 'Published';
        if (st) {
          const fresh = st.reads - (r.seenReads ?? 0);
          add(extra, h('p', { class: 'reads__line' }, icon('eye', { size: 18 }), st.reads === 0 ? 'Nobody has read it yet' : `Read by about ${st.reads.toLocaleString('en')} ${st.reads === 1 ? 'person' : 'people'}`,
            fresh > 0 && r.seenReads != null ? h('span', { class: 'pill pill--accent' }, `+${fresh} new`) : null,
            st.responses ? h('span', { class: 'pill' }, `${st.responses} ${st.responses === 1 ? 'response' : 'responses'}` ) : null));
          if (r.releaseDay && !r.openedSeen) banner.append(h('div', { class: 'callout' }, h('h3', null, `Your time capsule “${r.title}” has opened`), h('p', { class: 'muted' }, `It became public on ${fmtDay(r.releaseDay)}.`), button({ label: 'Open it', href: `/letter/${r.id}`, size: 'sm', variant: 'white' })));
        }
      }
    };
    paint(null);
    statusOf(r).then((st) => { if (document.contains(state)) paint(st); });
    return item(h('div', { class: 'my-item__top' }, state, h('span', { class: 'pill' }, catLabel(cfg, r.category)), h('span', { class: 'pill mono' }, r.ref)),
      h('h2', { class: 'my-item__title' }, r.title), h('p', { class: 'hint' }, `Written ${fmtDay(r.day)}`), extra,
      h('div', { class: 'my-item__actions' }, button({ label: 'Open', href: `/letter/${r.id}`, size: 'sm', variant: 'white' }),
        button({ label: 'Delete', size: 'sm', variant: 'orange', icon: 'trash', onClick: async () => {
          const ok = await confirmDialog({ title: `Delete “${r.title}”?`, text: 'It will be erased from the site, along with its responses. This cannot be undone.', confirm: 'Delete it', danger: true });
          if (!ok) return;
          try { await api.del(`/api/letters/${r.id}`, { headers: { 'x-author-token': r.token } }); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) { toast(e.message, 'error'); return; } }
          statusCache.delete(r.id); await lib.forgetWritten(r.id); toast('Deleted.');
        } }),
        button({ label: 'Forget on this device', size: 'sm', variant: 'quiet', onClick: async () => { if (await confirmDialog({ title: 'Forget this letter here?', text: 'The letter stays published, but this device will no longer hold the key to delete it.', confirm: 'Forget it', danger: true })) await lib.forgetWritten(r.id); } })));
  })));
}

function privateNotes(body, cfg, navigate) {
  clear(body);
  const rows = lib.live(lib.library().notes).sort((a, b) => b.at - a.at);
  body.append(h('p', { class: 'muted' }, 'Writing you finished but chose to keep. It was never sent anywhere. You can release it any time or leave it here for good.'));
  if (!rows.length) return body.append(emptyState({ title: 'Nothing kept privately yet', text: 'When you write something, you can press “Keep it private” instead of publishing. It will appear here.', action: button({ label: 'Write something', href: '/write', icon: 'pen' }) }));
  body.append(h('div', { class: 'my-list' }, rows.map((n) => {
    const locked = !!(n.openOn && n.openOn > cfg.today);
    const text = h('div', { class: 'letter-body', hidden: true }, locked ? null : paragraphs(n.body || ''));
    const toggle = button({ label: 'Read', size: 'sm', variant: 'white', icon: 'eye', onClick: () => {
      text.hidden = !text.hidden; toggle.lastChild.textContent = text.hidden ? 'Read' : 'Hide';
      if (!text.hidden && n.openOn && !n.openedSeen) lib.saveNote(n.id, { ...n, openedSeen: true }).catch(() => {});
    } });
    return item(h('div', { class: 'my-item__top' }, pill(locked ? 'To my future self' : 'Private'), h('span', { class: 'hint' }, locked ? `Opens ${fmtDay(n.openOn)}` : `Kept ${fmtDay(n.day)}`)),
      h('h2', { class: 'my-item__title' }, n.title || 'Untitled'), text,
      locked ? h('p', { class: 'hint' }, 'The app will not show this until the date. That lock is only in this app: anyone with this browser and the code could get around it, so it is a nudge to wait, not a safe.') : null,
      h('div', { class: 'my-item__actions' }, locked ? null : toggle,
        locked ? button({ label: 'Add a calendar reminder', size: 'sm', variant: 'quiet', icon: 'clock', onClick: () => download(new Blob([capsuleIcs({ day: n.openOn, origin: location.origin, uid: lib.uid() })], { type: 'text/calendar' }), 'dear-stranger-letter-to-myself.ics') }) : button({ label: 'Edit or release', href: `/write?note=${n.id}`, size: 'sm', variant: 'white', icon: 'pen' }),
        button({ label: 'Delete', size: 'sm', variant: 'orange', icon: 'trash', onClick: async () => { if (await confirmDialog({ title: 'Delete this private note?', text: 'It exists only on this device, and in your encrypted backup if you have one, so it cannot be recovered.', confirm: 'Delete', danger: true })) await lib.deleteNote(n.id); } })));
  })));
}

async function saved(body, cfg) {
  clear(body);
  const ids = lib.live(lib.library().saved).map((x) => x.id);
  if (!ids.length) return body.append(emptyState({ title: 'Nothing saved yet', text: 'Press “Save” on a letter to keep it here. Only this device knows which letters you saved.', action: button({ label: 'Find a letter', href: '/discover', icon: 'shuffle' }) }));
  body.append(h('div', { class: 'grid-cards', 'aria-busy': 'true' }));
  try {
    const r = await api.post('/api/lookup', { ids });
    clear(body);
    const ok = r.items.filter((i) => i.state === 'ok'); const gone = r.items.filter((i) => i.state === 'gone');
    if (ok.length) body.append(h('div', { class: 'grid-cards' }, ok.map((i) => letterCard(i, cfg))));
    gone.forEach((g) => body.append(item(h('p', null, `A letter you saved (${g.ref}) is no longer available. Its writer may have deleted it.`), h('div', { class: 'my-item__actions' }, button({ label: 'Remove from my list', size: 'sm', variant: 'ghost', onClick: () => lib.toggleSaved(g.id) })))));
  } catch (e) { clear(body).append(h('p', { class: 'field-error' }, e.message)); }
}

function responses(body, cfg) {
  clear(body);
  const rows = lib.live(lib.library().responses).sort((a, b) => b.at - a.at);
  if (!rows.length) return body.append(emptyState({ title: 'No responses sent from here', text: 'Kind words you leave on letters are listed here, so you can take them back.' }));
  body.append(h('div', { class: 'my-list' }, rows.map((r) => item(h('p', null, `“${r.text}”`), h('div', { class: 'my-item__actions' }, button({ label: 'See the letter', href: `/letter/${r.letterId}`, size: 'sm', variant: 'white' }),
    button({ label: 'Remove it', size: 'sm', variant: 'orange', icon: 'trash', onClick: async () => {
      try { await api.del(`/api/responses/${r.id}`, { headers: { 'x-author-token': r.token } }); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) { toast(e.message, 'error'); return; } }
      await lib.forgetResponse(r.id); toast('Removed.'); } }))))));
}

function drafts(body) {
  clear(body);
  const rows = lib.live(lib.library().drafts).sort((a, b) => b.at - a.at);
  if (!rows.length) return body.append(emptyState({ title: 'No drafts', text: 'Anything you start writing is saved here automatically, on this device only, until you publish or delete it.', action: button({ label: 'Start a letter', href: '/write', icon: 'pen' }) }));
  body.append(h('div', { class: 'my-list' }, rows.map((d) => item(h('h2', { class: 'my-item__title' }, d.title || 'Untitled'), h('p', { class: 'muted' }, (d.body || '').slice(0, 140) + ((d.body || '').length > 140 ? '...' : '')),
    h('div', { class: 'my-item__actions' }, button({ label: 'Continue', href: `/write?draft=${d.id}${d.echo ? `&echo=${d.echo}` : ''}`, size: 'sm', variant: 'white' }),
      button({ label: 'Delete draft', size: 'sm', variant: 'orange', icon: 'trash', onClick: async () => { if (await confirmDialog({ title: 'Delete this draft?', text: 'It exists only on this device, so it cannot be recovered.', confirm: 'Delete', danger: true })) await lib.deleteDraft(d.id); } }))))));
}

function backup(body, cfg, navigate, rerender) {
  clear(body);
  const st = lib.state();
  const keyBox = h('div', { class: 'stack' });
  const showKey = button({ label: 'Show my recovery key', variant: 'white', icon: 'key', onClick: async () => {
    const k = await lib.recoveryKey();
    clear(keyBox).append(h('div', { class: 'recovery-key', 'aria-label': 'Recovery key' }, k),
      h('p', { class: 'hint' }, 'Write this down or store it in a password manager. Anyone who has it can read your backup. We cannot recover it for you, so if it is lost, the backup is lost too.'),
      button({ label: 'Copy', size: 'sm', variant: 'white', icon: 'copy', onClick: async () => { try { await navigator.clipboard.writeText(k); toast('Copied. Paste it somewhere safe.', 'ok'); } catch { toast('That did not copy. Select the key and copy it by hand.', 'error'); } } }));
  } });

  const confirmBox = h('input', { type: 'checkbox', id: 'saved-key' });
  const enable = button({ label: 'Turn on encrypted backup', onClick: async () => {
    if (!confirmBox.checked) { toast('Tick the box once you have saved your recovery key.', 'error'); return; }
    setBusy(enable, true, 'Encrypting');
    try { await lib.enableBackup(); toast('Backup is on.', 'ok'); } catch (e) { toast(e.message, 'error'); setBusy(enable, false); }
  } });
  const disable = button({ label: 'Turn off and delete the server copy', variant: 'orange', size: 'sm', onClick: async () => { try { await lib.disableBackup(); toast('Backup removed from the server. Your library is still on this device.'); } catch (e) { toast(e.message, 'error'); } } });

  const restoreInput = h('input', { class: 'input mono', placeholder: 'XXXX-XXXX-XXXX-XXXX', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Recovery key', maxlength: 80 });
  const restoreErr = h('p', { class: 'field-error', role: 'alert' });
  const restoreBtn = button({ label: 'Restore', variant: 'white', onClick: async () => {
    restoreErr.textContent = ''; setBusy(restoreBtn, true, 'Restoring');
    try { await lib.restore(restoreInput.value); toast('Restored.', 'ok'); navigate('/me'); }
    catch (e) { restoreErr.textContent = e.message === 'bad_checksum' || e.message === 'bad_length' || e.message === 'bad_char' ? 'That does not look like a complete recovery key. Check for a missed character.' : e.message; setBusy(restoreBtn, false); }
  } });

  body.append(h('div', { class: 'bento bento--top' },
    h('section', { class: 'panel b-7 stack' },
      h('h2', { class: 'h2' }, st.backup.on ? 'Encrypted backup is on' : 'Encrypted backup is off'),
      st.backup.on
        ? [h('p', { class: 'muted' }, 'Your library is encrypted in your browser, and only the encrypted copy is stored on the server. It stays in sync across devices that have your recovery key.'), st.syncing ? h('p', { class: 'hint' }, 'Syncing') : st.error ? h('p', { class: 'field-error' }, st.error) : h('p', { class: 'hint' }, `Backup version ${st.backup.version}.`), disable]
        : [h('p', { class: 'muted' }, 'By default your library exists only on this device. If you clear your browser or lose the device, you lose the keys to delete your letters. Backup keeps an encrypted copy on the server so you can restore it somewhere else.'),
          h('ul', { class: 'explain' }, [
            ['lock', 'It is encrypted with AES-256 in your browser. The key comes from a secret that never leaves your device.'],
            ['eye', 'The server stores scrambled bytes it cannot read. It can see that a backup exists and roughly how large it is.'],
            ['key', 'The recovery key below is the only way back in, and nobody can reset it.']].map(([i, t]) => h('li', null, icon(i, { size: 20 }), h('span', null, t)))),
          showKey, keyBox,
          h('label', { class: 'switch' }, confirmBox, h('span', { class: 'switch__track' }), h('span', { class: 'switch__text' }, h('strong', null, 'I have saved my recovery key'), h('span', null, 'Backup only turns on after you confirm.'))), enable]),
    h('section', { class: 'panel panel--soft b-5 stack' }, h('h2', { class: 'h3' }, 'Restore on this device'),
      h('p', { class: 'muted' }, 'Paste a recovery key from another device. What is here now is merged in, so nothing is overwritten.'), restoreInput, restoreErr, restoreBtn),
    h('section', { class: 'panel b-6 stack' }, h('h2', { class: 'h3' }, 'Take a copy'),
      h('p', { class: 'muted' }, 'Download your library as a file. It holds the letters you wrote, your private notes and your deletion keys, so keep it somewhere safe.'),
      button({ label: 'Download my library', variant: 'white', size: 'sm', icon: 'download', onClick: async () => {
        download(await lib.exportJson(), 'dear-stranger-library.json'); } })),
    h('section', { class: 'panel panel--warn b-6 stack' }, h('h2', { class: 'h3' }, 'Erase everything here'),
      h('p', null, 'Deletes the library, drafts, keys and any server backup. Your published letters stay public, and you will lose the ability to delete them.'),
      button({ label: 'Erase my library', variant: 'white', size: 'sm', icon: 'trash', onClick: async () => { if (await confirmDialog({ title: 'Erase everything on this device?', text: 'This removes your library, drafts and deletion keys, and your encrypted backup if you have one. It cannot be undone.', confirm: 'Erase it all', danger: true })) { await lib.wipe(); toast('Erased.'); navigate('/'); } } }))));
}
