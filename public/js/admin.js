// Admin console. It talks only to /admin/api/*, which can return counts and held/reported PUBLIC text.
import { h, add, clear, button, pill, icon, toast, setBusy, confirmDialog, logoMark, emptyState } from './ui.js';

const HDR = { 'x-elsewhere-admin': '1' };
async function call(method, path, body) {
  let res;
  try { res = await fetch(`/admin/api${path}`, { method, credentials: 'same-origin', cache: 'no-store', headers: { ...HDR, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw Object.assign(new Error('Couldn’t reach the server.'), { status: 0 }); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || 'Request failed.'), { status: res.status, code: data.error });
  return data;
}

const shell = document.getElementById('shell');
const SECTIONS = [['overview', 'Overview'], ['queue', 'Moderation queue'], ['curated', 'Letter of the day'], ['categories', 'Categories'], ['settings', 'Settings'], ['health', 'Health'], ['boundaries', 'What I can’t see'], ['audit', 'Audit log']];
let current = 'overview';
let totp = false;

const top = (actions) => h('header', { class: 'site-header' }, h('div', { class: 'container site-header__in' }, h('span', { class: 'logo' }, logoMark(), 'Dear Stranger ', h('span', { class: 'pill pill--yellow' }, 'admin')), h('div', { class: 'nav' }, actions)));

async function boot() {
  try { const s = await call('GET', '/session'); totp = s.totp; showApp(); } catch (e) {
    if (e.code === 'admin_disabled') return showDisabled();
    showLogin();
  }
}

function showDisabled() {
  clear(shell).append(top(), h('main', { class: 'container page' }, h('div', { class: 'panel stack' }, h('h1', { class: 'h2' }, 'Admin console is switched off'),
    h('p', { class: 'muted' }, 'No admin secret is configured on this server, so there is no login at all. To enable it, run '), h('pre', { class: 'q-body' }, 'npm run admin-init'), h('p', { class: 'muted' }, 'and set the printed ADMIN_SECRET_SHA256 (and optionally ADMIN_TOTP_SECRET) as environment variables.'))));
}

function showLogin() {
  const secret = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', 'aria-label': 'Admin secret', required: true });
  const code = h('input', { class: 'input', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, 'aria-label': 'Authenticator code', placeholder: '123456' });
  const err = h('p', { class: 'field-error', role: 'alert' });
  const btn = button({ label: 'Sign in', type: 'submit', variant: 'blue' });
  const form = h('form', { class: 'stack', onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; setBusy(btn, true, 'Checking');
    try { await call('POST', '/login', { secret: secret.value, code: code.value }); secret.value = ''; showApp(); }
    catch (er) { err.textContent = er.status === 429 ? er.message : er.status === 503 ? er.message : 'That didn’t work.'; setBusy(btn, false); }
  } }, h('div', { class: 'field' }, h('label', null, 'Admin secret'), secret), h('div', { class: 'field' }, h('label', null, 'Authenticator code', h('span', { class: 'hint' }, ' (if you set one up)')), code), err, btn);
  clear(shell).append(top(), h('main', { class: 'container page' }, h('div', { class: 'write' }, h('div', { class: 'panel stack' }, h('h1', { class: 'h2' }, 'Admin sign-in'), h('p', { class: 'muted' }, 'This console can see counts and the public text of reported items. It can’t see anyone’s private library, identity or IP.'), form))));
}

async function logout() { try { await call('POST', '/logout'); } catch { /* ignore */ } showLogin(); }

function showApp() {
  const body = h('div', { class: 'stack', id: 'admin-body' });
  const navBtns = SECTIONS.map(([k, l]) => h('button', { class: 'btn btn--ghost btn--sm', type: 'button', 'data-k': k, onclick: () => open(k) }, l));
  const open = async (k) => {
    current = k; navBtns.forEach((b) => b.setAttribute('aria-current', String(b.dataset.k === k)));
    clear(body).append(h('p', { class: 'muted' }, 'Loading'));
    try { clear(body); await VIEWS[k](body); } catch (e) { if (e.status === 401 || e.status === 403) { showLogin(); return; } clear(body).append(h('p', { class: 'field-error' }, e.message)); }
  };
  clear(shell).append(top(button({ label: 'Sign out', size: 'sm', variant: 'white', onClick: logout })),
    h('main', { class: 'container admin' }, h('nav', { class: 'admin__nav', 'aria-label': 'Admin' }, navBtns), body));
  open(current);
}

const kpi = (n, l, cls = '') => h('div', { class: `panel ${cls} kpi` }, h('div', { class: 'kpi__n' }, String(n)), h('div', { class: 'kpi__l' }, l));

const VIEWS = {
  async overview(b) {
    const o = await call('GET', '/overview');
    const max = Math.max(1, ...o.byCategory.map((c) => c.n));
    b.append(h('h1', { class: 'h2' }, 'Overview'),
      h('div', { class: 'bento' },
        h('div', { class: 'b-3' }, kpi(o.letters.published, 'Published letters', 'panel--yellow')), h('div', { class: 'b-3' }, kpi(o.responses.published, 'Responses', 'panel--pink')),
        h('div', { class: 'b-3' }, kpi(o.queue.letters + o.queue.responses, 'Waiting for review', o.queue.letters + o.queue.responses ? 'panel--orange' : 'panel--green')), h('div', { class: 'b-3' }, kpi(o.encryptedBackups, 'Encrypted backups (opaque)', 'panel--blue')),
        h('div', { class: 'panel b-6 stack' }, h('h2', { class: 'h3' }, 'Letters by category'), h('div', { class: 'bars' }, o.byCategory.map((c) => h('div', { class: 'bar' }, h('span', null, c.category), h('span', { class: `bar__fill w-${Math.max(1, Math.round((c.n / max) * 20))}` }), h('span', null, c.n))))),
        h('div', { class: 'panel b-6 stack' }, h('h2', { class: 'h3' }, 'At a glance'),
          h('ul', { class: 'explain' }, [`${o.letters.sealed} sealed time capsules`, `${o.letters.echoes} echoes`, `${o.letters.removed} removed`, `${o.reports.open} open reports`, `${o.letters.examples} fictional example letters`].map((t) => h('li', null, icon('check', { size: 18 }), t))),
          o.letters.examples ? button({ label: 'Remove the example letters', variant: 'orange', size: 'sm', icon: 'trash', onClick: async () => {
            if (!await confirmDialog({ title: 'Remove all example letters?', text: 'This deletes the fictional sample letters and their responses. Real letters aren’t touched.', confirm: 'Remove them', danger: true })) return;
            const r = await call('POST', '/purge-examples'); toast(`Removed ${r.removed} example letters.`, 'ok'); open('overview'); } }) : null)),
      h('div', { class: 'panel stack' }, h('h2', { class: 'h3' }, 'Is it working?'),
        h('p', { class: 'muted' }, o.engagement.lettersAtLeastAWeekOld
          ? `${o.engagement.reachedShare}% of letters older than a week have been answered or echoed (${o.engagement.reachedWithinAWeek} of ${o.engagement.lettersAtLeastAWeekOld}).`
          : 'Nothing is a week old yet, so there is nothing to measure.'),
        h('p', { class: 'muted' }, `${o.engagement.echoShare ?? 0}% of real letters are echoes. ${o.engagement.sealedCapsules} real time capsules are waiting.`),
        h('p', { class: 'hint' }, 'These are totals over letters. Nothing here is tied to a visitor, so it cannot tell you who came back. That is on purpose.')),
      h('p', { class: 'hint' }, 'The only thing this console can say about private libraries is how many opaque encrypted rows exist. It has no way to open them.'));
    b.querySelectorAll('.bar__fill').forEach((e) => { /* width classes are defined in CSS */ });
  },

  async queue(b) {
    const q = await call('GET', '/queue');
    const act = async (type, id, action, card) => { try { await call('POST', `/queue/${type}/${id}/${action}`); card.remove(); toast('Done.', 'ok'); if (!b.querySelector('.q-item')) VIEWS.queue(clear(b)); } catch (e) { toast(e.message, 'error'); } };
    const card = (type, it) => {
      const c = h('article', { class: 'q-item' });
      add(c, h('div', { class: 'row' }, pill(type), pill(it.status), it.hold_reason ? pill(it.hold_reason.split(',').join(' · '), 'pill--pink') : null, h('span', { class: 'mono hint' }, it.id)),
        it.title !== undefined ? h('h3', { class: 'h3' }, it.title || '(untitled)') : null, h('div', { class: 'q-body' }, it.body),
        it.reports.length ? h('div', { class: 'stack' }, h('p', { class: 'eyebrow' }, `${it.reports.length} report${it.reports.length > 1 ? 's' : ''}`), it.reports.map((r) => h('p', { class: 'hint' }, `${r.reason}${r.note ? `: “${r.note}”` : ''} (${r.day})`))) : null,
        h('div', { class: 'row' }, button({ label: 'Looks fine, keep it', size: 'sm', variant: 'white', onClick: () => act(type, it.id, 'approve', c) }),
          type === 'letter' ? button({ label: 'Keep, add support note', size: 'sm', variant: 'ghost', onClick: () => act(type, it.id, 'care', c) }) : null,
          button({ label: 'Remove (erases text)', size: 'sm', variant: 'orange', icon: 'trash', onClick: async () => { if (await confirmDialog({ title: 'Remove this?', text: 'The text is erased, not just hidden. It can’t be undone.', confirm: 'Remove', danger: true })) act(type, it.id, 'remove', c); } })));
      return c;
    };
    b.append(h('h1', { class: 'h2' }, 'Moderation queue'), h('p', { class: 'muted' }, 'Only public text that was held by the automatic checks or reported by readers. Nothing here shows who wrote it.'));
    if (!q.letters.length && !q.responses.length) b.append(emptyState({ title: 'Nothing waiting', text: 'No letters or responses are held or reported.' }));
    q.letters.forEach((l) => b.append(card('letter', l)));
    q.responses.forEach((r) => b.append(card('response', r)));
  },

  async curated(b) {
    const { items } = await call('GET', '/curated');
    const pinned = items.filter((i) => i.pinned).length;
    const rows = items.map((it) => {
      const btn = button({ label: it.pinned ? 'Unpick' : 'Pick', size: 'sm', variant: it.pinned ? 'ghost' : 'white', onClick: async () => {
        try { await call('POST', `/curated/${it.id}`, { pinned: !it.pinned }); toast(it.pinned ? 'Removed from the pool.' : 'Added to the pool.', 'ok'); clear(b); VIEWS.curated(b); } catch (e) { toast(e.message, 'error'); } } });
      return h('div', { class: 'q-item' }, h('div', { class: 'row' }, it.pinned ? pill('picked', 'pill--yellow') : null, pill(it.category), h('span', { class: 'mono hint' }, `${it.id} · ${it.day}`)), h('h3', { class: 'h3' }, it.title || '(untitled)'), btn);
    });
    b.append(h('h1', { class: 'h2' }, 'Letter of the day'),
      h('p', { class: 'muted' }, `Pick letters you would be glad to show a first-time visitor. One is chosen from the picked pool each day, and none repeats within 90 days. When nothing is left in the pool, the site falls back to any eligible letter. ${pinned} picked.`),
      items.length ? rows : emptyState({ title: 'No eligible letters yet', text: 'A letter needs to be published, at least 200 characters, and open to featuring.' }));
  },

  async categories(b) {
    const { categories } = await call('GET', '/categories');
    const row = (c) => {
      const label = h('input', { class: 'input', value: c.label, 'aria-label': 'Label' }); const blurb = h('input', { class: 'input', value: c.blurb || '', 'aria-label': 'Blurb' });
      const color = h('select', { class: 'select', 'aria-label': 'Colour' }, ['yellow', 'pink', 'blue', 'green', 'orange', 'purple'].map((x) => h('option', { value: x, selected: x === c.color }, x)));
      const active = h('input', { type: 'checkbox', checked: !!c.active, 'aria-label': 'Active' });
      return h('div', { class: 'q-item' }, h('div', { class: 'row' }, h('strong', { class: 'mono' }, c.slug), h('label', { class: 'row' }, active, 'Active')), label, blurb, color,
        button({ label: 'Save', size: 'sm', variant: 'white', onClick: async () => { try { await call('POST', '/categories', { slug: c.slug, label: label.value, blurb: blurb.value, color: color.value, sort: c.sort, active: active.checked }); toast('Saved.', 'ok'); } catch (e) { toast(e.message, 'error'); } } }));
    };
    const ns = h('input', { class: 'input', placeholder: 'slug (e.g. apology)', 'aria-label': 'New slug' }); const nl = h('input', { class: 'input', placeholder: 'Label', 'aria-label': 'New label' });
    add(b, h('h1', { class: 'h2' }, 'Categories'), categories.map(row),
      h('div', { class: 'panel stack' }, h('h2', { class: 'h3' }, 'Add a category'), ns, nl, button({ label: 'Add', size: 'sm', onClick: async () => { try { await call('POST', '/categories', { slug: ns.value, label: nl.value, color: 'yellow' }); toast('Added.', 'ok'); open(current); } catch (e) { toast(e.message, 'error'); } } })));
    function open() { clear(b); VIEWS.categories(b); }
  },

  async settings(b) {
    const { settings, rules } = await call('GET', '/settings');
    const inputs = {};
    const fields = Object.keys(rules).map((k) => { inputs[k] = h('input', { class: 'input', type: 'number', min: rules[k][0], max: rules[k][1], value: settings[k], 'aria-label': k }); return h('div', { class: 'field' }, h('label', null, k.replace(/_/g, ' ')), inputs[k], h('span', { class: 'hint' }, `${rules[k][0]} to ${rules[k][1]}`)); });
    const terms = h('textarea', { class: 'textarea', rows: 3, 'aria-label': 'Blocked terms' }, settings.blocked_terms || '');
    b.append(h('h1', { class: 'h2' }, 'Settings'), h('div', { class: 'panel stack' }, h('div', { class: 'bento' }, fields.map((f) => h('div', { class: 'b-4' }, f))),
      h('div', { class: 'field' }, h('label', null, 'Blocked terms (comma separated; matching letters are held for review)'), terms),
      button({ label: 'Save settings', variant: 'blue', onClick: async () => {
        const body = { blocked_terms: terms.value }; for (const [k, i] of Object.entries(inputs)) body[k] = i.value;
        try { await call('PUT', '/settings', body); toast('Saved.', 'ok'); } catch (e) { toast(e.message, 'error'); } } })));
  },

  async health(b) {
    const x = await call('GET', '/health');
    const yn = (v) => (v ? 'yes' : 'no');
    b.append(h('h1', { class: 'h2' }, 'Health'), h('div', { class: 'panel stack' }, h('ul', { class: 'explain' }, [
      `Runtime: ${x.runtime}`, `Database: ${x.database.kind}, ${x.database.sizeBytes != null ? `${(x.database.sizeBytes / 1024 / 1024).toFixed(2)} MB` : 'size n/a'}, schema v${x.database.schemaVersion}`,
      `Last database backup: ${x.lastBackupDay || 'never. Run npm run backup'}`, `Admin secret set: ${yn(x.configured.adminSecret)} · Authenticator on: ${yn(x.configured.adminTotp)} · Secure cookies: ${yn(x.configured.secureCookies)}`,
      `Anti-abuse: proof-of-work ${x.abusePrevention.powBits} bits, ${x.abusePrevention.lettersPerHour} letters/hour/connection, links held: ${yn(x.abusePrevention.holdLinks)}`].map((t) => h('li', null, icon('check', { size: 18 }), t)))));
  },

  async boundaries(b) {
    const x = await call('GET', '/boundaries');
    b.append(h('h1', { class: 'h2' }, 'What this console can’t see'), h('p', { class: 'muted' }, 'These limits come from the server’s design, not from hidden buttons. The tests check them.'),
      h('div', { class: 'truth' }, h('div', { class: 'panel panel--orange stack' }, h('h2', { class: 'h3' }, 'Cannot'), h('ul', { class: 'explain' }, x.cannot.map((t) => h('li', null, icon('x', { size: 18 }), t)))),
        h('div', { class: 'panel panel--green stack' }, h('h2', { class: 'h3' }, 'Can'), h('ul', { class: 'explain' }, x.can.map((t) => h('li', null, icon('check', { size: 18 }), t))))));
  },

  async audit(b) {
    const { entries } = await call('GET', '/audit');
    b.append(h('h1', { class: 'h2' }, 'Audit log'), h('p', { class: 'muted' }, 'Every moderation action and sign-in. It records what was done, never who wrote anything.'),
      entries.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, h('thead', null, h('tr', null, ['Day', 'Action', 'Target', 'Detail'].map((t) => h('th', null, t)))), h('tbody', null, entries.map((e) => h('tr', null, [e.day, e.action, e.target, e.detail].map((t) => h('td', { class: 'mono' }, t || '')))))))
        : emptyState({ title: 'Nothing logged yet' }));
  },
};

boot();
