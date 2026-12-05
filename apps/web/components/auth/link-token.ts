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
// link, not the previous one again. A reload or Back clears the fragment, so a usable token is also kept for this tab alone
// (sessionStorage, gone with the tab), by page; it is read only when the address has no fragment at all.
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The token for this page: the fragment's (kept, or the kept one dropped when the fragment's is unusable), else the one kept for a reload. */
export function linkTokenFor(here: Here, store: Store | null): string | null {
  const key = `link-token:${here.location.pathname}`;
  // Storage is only a memory for a reload: when it refuses (private mode, full), the token read from the fragment is still the answer.
  const keep = (put: (s: Store) => void) => { try { if (store !== null) put(store); } catch { /* no reload memory */ } };
  if (!here.location.hash) {
    try { return store?.getItem(key) ?? null; } catch { return null; }
  }
  const token = takeLinkToken(here);
  keep((s) => (token === null ? s.removeItem(key) : s.setItem(key, token)));
  return token;
}

let taken: string | null | undefined;
function current(): string | null | undefined {
  if (typeof window === 'undefined') return undefined;
  if (taken === undefined || window.location.hash !== '') {
    let store: Store | null = null;
    try { store = window.sessionStorage; } catch { /* blocked: no reload memory */ }
    taken = linkTokenFor(window, store);
  }
  return taken;
}
const subscribe = (notify: () => void) => {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
};
/** The token of the link this page was opened from: undefined before the page is in the browser, null for a bad link. */
export const useLinkToken = (): string | null | undefined => useSyncExternalStore(subscribe, current, () => undefined);
