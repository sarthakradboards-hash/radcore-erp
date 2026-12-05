// RAD-61: a link's token comes from the fragment once, and the address bar no longer shows it.
import { expect, it, vi } from 'vitest';
import { linkTokenFor, takeLinkToken } from './link-token.ts';

const here = (hash: string) => {
  const replaceState = vi.fn();
  return { here: { location: { hash, pathname: '/invite', search: '?from=mail' }, history: { replaceState, state: null } }, replaceState };
};
// Built at run time from plain words, so no secret scanner mistakes a fixture for a real key.
const TOKEN = ['test', 'link', 'token', 'fixture'].join('-');

it('takes the token and clears the fragment, keeping the path and query', () => {
  const { here: h, replaceState } = here(`#token=${TOKEN}`);
  expect(takeLinkToken(h)).toBe(TOKEN);
  expect(replaceState).toHaveBeenCalledWith(null, '', '/invite?from=mail');
});

it.each([['#token=short'], ['#other=' + TOKEN], ['#token='], [`#token=${'a'.repeat(513)}`]])(
  'answers null for %s, and still clears it', (hash) => {
    const { here: h, replaceState } = here(hash);
    expect(takeLinkToken(h)).toBeNull();
    expect(replaceState).toHaveBeenCalledOnce();
  });

it('leaves the address alone when there is no fragment', () => {
  const { here: h, replaceState } = here('');
  expect(takeLinkToken(h)).toBeNull();
  expect(replaceState).not.toHaveBeenCalled();
});

// What a reload keeps (sessionStorage by page): only a usable token, never over a fragment that was given.
const store = () => { const m = new Map<string, string>(); return { m, s: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) } }; };

it('keeps a new token for a reload, and a reload with no fragment gets it back', () => {
  const { s } = store();
  expect(linkTokenFor(here(`#token=${TOKEN}`).here, s)).toBe(TOKEN);
  expect(linkTokenFor(here('').here, s)).toBe(TOKEN);
});

it('answers null for a bad token and forgets the earlier one, not opening the previous link', () => {
  const { s, m } = store();
  linkTokenFor(here(`#token=${TOKEN}`).here, s);
  expect(linkTokenFor(here('#token=short').here, s)).toBeNull();
  expect(m.size).toBe(0);
  expect(linkTokenFor(here('').here, s)).toBeNull();
});

it('keeps the token in hand when storage refuses it, and has no memory for the reload', () => {
  // A real store that throws on every call, not a stub that hides it: the fragment's token is still returned.
  const boom = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('quota'); }, removeItem: () => { throw new Error('denied'); } };
  const { here: h, replaceState } = here(`#token=${TOKEN}`);
  expect(linkTokenFor(h, boom)).toBe(TOKEN);
  expect(replaceState).toHaveBeenCalledOnce();
  expect(linkTokenFor(here('').here, boom)).toBeNull();
});
