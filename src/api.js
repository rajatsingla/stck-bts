/**
 * The stck write API (reactor), called straight from the browser.
 *
 * Auth is the creator's raw session id in `Authorization` (no `Bearer`).
 *
 * The api.stck.me gateway adds CORS headers to successful answers only, so an
 * error answer (401, 409, 422, 429, 5xx) reaches the page as a failed fetch with
 * no status. Callers can't tell a rejection from a dropped connection; they stop
 * and let the user retry, and publish.js resumes where it left off.
 */
const BASE = 'https://api.stck.me/api/w';

export class ApiError extends Error {
  constructor(message, status = null) {
    super(message);
    this.status = status;
  }
}

async function request(method, path, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = token;
  let body;
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  } else if (form) {
    body = form;
  }

  let response;
  try {
    response = await fetch(`${BASE}/${path}`, { method, headers, body });
  } catch {
    const reason = navigator.onLine === false ? 'you are offline' : 'stck rejected it or the connection dropped';
    throw new ApiError(`${method} ${path} failed: ${reason}`);
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new ApiError(`${method} ${path} -> ${response.status} ${text.slice(0, 300)}`, response.status);
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

/** email or mobile + password -> session id. Same session the user's browser holds. */
export function signIn({ email, mobile, password }) {
  return request('POST', 'signin', { json: email ? { email, password } : { mobile, password } });
}

export function createClient(token) {
  const call = (method, path, options = {}) => request(method, path, { ...options, token });
  return {
    /** { id, name, email, site_id, ... } -- site_id is null for a reader without a site */
    user: () => call('GET', 'users/me'),
    /** cached account: { id, name, domain, custom_domain, groups, ... } */
    account: () => call('GET', 'me'),

    /** -> new post id */
    createPost: (siteId, payload) => call('POST', `${siteId}/posts`, { json: payload }),
    /** -> new version */
    patchPost: (siteId, postId, payload) => call('PATCH', `${siteId}/posts/${postId}`, { json: payload }),
    publishPost: (siteId, postId) =>
      call('POST', `${siteId}/posts/${postId}/publish`, { json: { publish_newsletter: false } }),
    /** a story's chapters, drafts included: [{ id, title, status, ... }] */
    children: (siteId, postId) => call('GET', `${siteId}/posts/${postId}/children`),

    /** -> { image, fallback, meta: { width, height, prominent_color } } */
    uploadImage: (siteId, postId, blob, name, postSubtype) => {
      const form = new FormData();
      form.append('image', blob, name);
      form.append('name', name);
      form.append('post_subtype', postSubtype);
      return call('POST', `sites/${siteId}/posts/${postId}/images`, { form });
    },
  };
}
