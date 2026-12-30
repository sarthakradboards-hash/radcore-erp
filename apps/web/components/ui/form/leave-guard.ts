'use client';
// Leaving a half-filled form asks first (RAD-277): a form the person touched and changed, and has not saved.
import { useEffect, useRef, useState } from 'react';
import { t } from '../../../lib/i18n/index.ts';

/** Whether this click on a link takes the page away from what is on it. */
function leaves(e: MouseEvent): boolean {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
  if (!(link instanceof HTMLAnchorElement) || link.target === '_blank' || link.hasAttribute('download')) return false;
  return link.href.split('#')[0] !== location.href.split('#')[0];
}

export function useLeaveGuard(dirty: boolean): { acted: () => void; saved: () => void } {
  // A value the screen fills in by itself is not the person's typing, so nothing is asked until they act on the form.
  const touched = useRef(false);
  const [actions] = useState(() => ({ acted: () => { touched.current = true; }, saved: () => { touched.current = false; } }));
  useEffect(() => {
    if (!dirty) return;
    const unload = (e: BeforeUnloadEvent) => { if (touched.current) e.preventDefault(); };
    // Ahead of Next's own link handler, which keeps to a cancelled click.
    // shortcut: links, reload and close only; the browser's Back button and router.push are not asked about. Add when Next has a
    // way to hold a navigation.
    const click = (e: MouseEvent) => {
      if (!touched.current || !leaves(e)) return;
      if (window.confirm(t('kit.form.leave'))) touched.current = false;
      else e.preventDefault();
    };
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', click, true);
    };
  }, [dirty]);
  return actions;
}
