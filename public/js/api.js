// Thin fetch wrapper. No cookies are ever sent for public routes (credentials: 'omit'),
// no tracking headers, and errors are turned into friendly messages.
import { solvePow } from './crypto.js';

export class ApiError extends Error {
  constructor(status, code, message, extra) { super(message); this.status = status; this.code = code; this.extra = extra; }
}

async function raw(method, path, { body, headers = {}, signal } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method, credentials: 'omit', cache: 'no-store', signal,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'network', 'Could not reach Dear Stranger. Check your connection and try again.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new ApiError(res.status, data?.error || 'error', data?.message || 'Something went wrong. Please try again.', data);
  return data;
}

export const api = {
  get: (path, opts) => raw('GET', path, opts),
  post: (path, body, opts) => raw('POST', path, { ...opts, body }),
  put: (path, body, opts) => raw('PUT', path, { ...opts, body }),
  patch: (path, body, opts) => raw('PATCH', path, { ...opts, body }),
  del: (path, opts) => raw('DELETE', path, opts),

  /** Proof-of-work: a few hundred ms of hashing on the writer's device instead of a third-party captcha. */
  async withPow(path, body, opts) {
    const ch = await raw('POST', '/api/challenge', { body: {} });
    const pow = await solvePow(ch);
    return raw('POST', path, { ...opts, body: { ...body, pow } });
  },
};

let configPromise = null;
export const getConfig = () => (configPromise ||= api.get('/api/config').catch((e) => { configPromise = null; throw e; }));
