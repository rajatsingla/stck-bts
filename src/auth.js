/**
 * The session id lives in sessionStorage (this tab only). It is the user's real
 * stck session, shared with their browser: never call reactor's `signout`, which
 * ends every session the user has. "Sign out" here only forgets it.
 */
const KEY = 'pdf_chapters.session';

export const loadToken = () => sessionStorage.getItem(KEY);
export const saveToken = (token) => sessionStorage.setItem(KEY, token);
export const forgetToken = () => sessionStorage.removeItem(KEY);

/** A `#token=...` handed over by the bookmarklet; removed from the address bar once read. */
export function takeTokenFromUrl() {
  const match = window.location.hash.match(/[#&]token=([^&]+)/);
  if (!match) return null;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return decodeURIComponent(match[1]);
}

/**
 * Run on a stck.me page, it reads the `__s` session cookie (tango sets it on
 * .stck.me from JS, so it isn't HttpOnly) and opens this tool with it in the URL
 * fragment, which browsers never send to a server.
 */
export function bookmarklet(toolUrl) {
  const code = `(()=>{const m=document.cookie.match(/(?:^|; )__s=([^;]+)/);if(!m){alert('Sign in to stck.me in this tab first, then click the bookmark again.');return}window.open(${JSON.stringify(toolUrl)}+'#token='+m[1],'_blank')})()`;
  return `javascript:${encodeURIComponent(code)}`;
}
