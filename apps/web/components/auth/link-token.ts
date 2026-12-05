// Invite and password-reset links carry their token in the URL fragment, `/invite#token=…` (ADR-001 §7a, RAD-61):
// browsers never send a fragment to the server or in Referer, so it stays out of logs. The page takes it once,
// clears it from the address bar (so it isn't left in history, a screenshot or a shared tab), and posts it in a body.
import { useSyncExternalStore } from 'react';

type Here = { location: Pick<Location, 'hash' | 'pathname' | 'search'>; history: Pick<History, 'replaceState' | 'state'> };

/**
 * The link's token, or null when there's none or it can't be one. Clears the fragment either way.
 * @public sign-in screen API: its first callers are RAD-55's invite and password-reset pages.
 */
export function takeLinkToken(here: Here = window): string | null {
  const { location, history } = here;
  if (!location.hash) return null;
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  // The same bounds as the contracts' token field; the server decides whether it is valid.
  return token !== null && token.length >= 16 && token.length <= 512 ? token : null;
}

// A public link's page takes the token once and remembers it until another link arrives: pasting a second link into the same tab
// changes only the fragment (no reload), and `hashchange` is how the page hears of it. A fragment holding no usable token is a bad
// link, not the previous one again.
// A reload or Back clears the fragment, so the token is also kept for this tab alone (sessionStorage, gone with the tab), by page.
let taken: string | null | undefined;
function current(): string | null | undefined {
  if (typeof window === 'undefined') return undefined;
  const key = `link-token:${window.location.pathname}`;
  if (taken === undefined || window.location.hash !== '') {
    taken = takeLinkToken();
    if (taken !== null) window.sessionStorage.setItem(key, taken);
    else if (window.location.hash === '') taken = window.sessionStorage.getItem(key);
  }
  return taken;
}
const subscribe = (notify: () => void) => {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
};
/** The token of the link this page was opened from: undefined before the page is in the browser, null for a bad link. */
export const useLinkToken = (): string | null | undefined => useSyncExternalStore(subscribe, current, () => undefined);
