// A tiny History-API router. Routes are lazy-loaded modules: default export (ctx) => Node | {node,title,calm}.
const table = [];
export function route(pattern, loader) {
  const names = [];
  const re = new RegExp('^' + pattern.replace(/:([a-z]+)/g, (_, n) => { names.push(n); return '([^/]+)'; }) + '/?$');
  table.push({ re, names, loader });
}
export function match(pathname) {
  for (const r of table) {
    const m = r.re.exec(pathname);
    if (m) return { loader: r.loader, params: Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])])) };
  }
  return null;
}

let onNav = () => {};
export function start(handler) {
  onNav = handler;
  addEventListener('popstate', () => onNav({ replace: true }));
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || a.target || a.hasAttribute('download') || a.origin !== location.origin) return;
    if (a.pathname.startsWith('/admin')) return;
    e.preventDefault();
    navigate(a.pathname + a.search + a.hash);
  });
}
export function navigate(url, { replace = false } = {}) {
  if (replace) history.replaceState(null, '', url); else history.pushState(null, '', url);
  onNav({ replace });
}
