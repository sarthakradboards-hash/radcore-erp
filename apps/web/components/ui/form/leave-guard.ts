'use client';
// Leaving a half-filled form asks first (RAD-277): a form the person touched and changed, and has not saved.
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { t } from '../../../lib/i18n/index.ts';

/** Whether this click on a link takes the page away from what is on it. */
function leaves(e: MouseEvent): boolean {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
  if (!(link instanceof HTMLAnchorElement) || link.target === '_blank' || link.hasAttribute('download')) return false;
  return link.href.split('#')[0] !== location.href.split('#')[0];
}

/** The unsaved forms of the dialog they are in, so closing it asks too. */
export const LeaveContext = createContext<Set<() => boolean> | null>(null);

/** Whether the dialog holding these forms may close: nothing unsaved, or the person said yes. */
export function mayClose(forms: ReadonlySet<() => boolean>): boolean {
  return ![...forms].some((unsaved) => unsaved()) || window.confirm(t('kit.form.leave'));
}

// The clicks and Backs a person has already said yes to: a page with two half-filled forms asks once.
const allowed = new WeakSet<Event>();

// A download or signing out moves the window without losing anything worth asking about.
let quietUntil = 0;
export function assignQuietly(url: string) {
  quietUntil = Date.now() + 2000;
  window.location.assign(url);
}

/** `values` reads what is in the boxes; `on` is false for a filter, which holds nothing to lose. */
export function useLeaveGuard(dirty: boolean, values: () => unknown, on: boolean) {
  // A value the screen fills in by itself is not the person's typing, so nothing is asked until they act on the form.
  const touched = useRef(false);
  // What the last save sent: boxes that still hold it have nothing to lose, though they differ from the defaults.
  const sent = useRef<string | undefined>(undefined);
  const dialog = useContext(LeaveContext);
  const [actions] = useState(() => ({
    acted: () => { touched.current = true; },
    /** Called as a save starts, so a screen that moves on from inside it isn't asked about. Returns the undo for a refusal. */
    saving: (now: unknown) => {
      const before = sent.current;
      sent.current = JSON.stringify(now);
      return () => { sent.current = before; };
    },
  }));
  useEffect(() => {
    if (!dirty || !on) return;
    const unsaved = () => touched.current && JSON.stringify(values()) !== sent.current;
    const unload = (e: BeforeUnloadEvent) => { if (Date.now() > quietUntil && unsaved()) e.preventDefault(); };
    // Ahead of Next's own link handler, which keeps to a cancelled click.
    // shortcut: not router.push. Add when Next has a way to hold a navigation.
    const ask = (e: Event) => {
      if (allowed.has(e) || window.confirm(t('kit.form.leave'))) {
        allowed.add(e);
        touched.current = false;
      } else e.preventDefault();
    };
    // A refusal cancels the event, which the other forms on the page see and leave alone.
    const click = (e: MouseEvent) => { if (unsaved() && leaves(e)) ask(e); };
    // Back and Forward within the app fire no beforeunload. The Navigation API can refuse them before Next hears of them.
    // shortcut: a browser without it goes back unasked, and one that has asked once lets a second Back with no click between
    // through (it won't let a page trap the person).
    // shortcut: WebKit (Safari, every iPhone browser) is left out, by name as nothing to test for shows it: a refused Back
    // still moves its place in the history, so the next leaves the app. Drop this once WebKit holds its place.
    const history = navigator.vendor.startsWith('Apple') ? undefined : (window as { navigation?: EventTarget }).navigation;
    const traverse = (e: Event) => {
      const n = e as Event & { navigationType?: string; hashChange?: boolean };
      // Already refused by another form on the page, or only the #part of the address.
      if (n.navigationType !== 'traverse' || n.hashChange || e.defaultPrevented || !e.cancelable || !unsaved()) return;
      ask(e);
    };
    history?.addEventListener('navigate', traverse);
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', click, true);
    dialog?.add(unsaved);
    return () => {
      history?.removeEventListener('navigate', traverse);
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', click, true);
      dialog?.delete(unsaved);
    };
  }, [dirty, on, values, dialog]);
  return actions;
}
