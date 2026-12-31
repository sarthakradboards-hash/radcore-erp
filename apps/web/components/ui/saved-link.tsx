'use client';

// Where a save the person has already left ended up (RAD-277). It takes a place at the top of the page, so it covers
// nothing, and has no timer: it goes when closed, pressed, or left behind after it was on screen.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { t } from '../../lib/i18n/index.ts';
import './saved-link.css';

let saved = '';
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Shows or removes the line, then scrolls by as much as it moved the box being typed in: someone further down sees no jump. */
function setSaved(href: string): void {
  // Queued, as flushSync may not run inside an effect.
  queueMicrotask(() => {
    const main = document.querySelector('main');
    const at = window.scrollY > 0 && main !== null ? (main.contains(document.activeElement) ? document.activeElement! : main) : null;
    const root = document.documentElement;
    // The browser's own anchoring is off meanwhile, or it would move the page a second time. WebKit may have none.
    root.style.overflowAnchor = 'none';
    const before = at?.getBoundingClientRect().top ?? 0;
    flushSync(() => { saved = href; for (const listener of listeners) listener(); });
    if (at !== null) window.scrollBy({ top: at.getBoundingClientRect().top - before, behavior: 'instant' });
    requestAnimationFrame(() => { root.style.overflowAnchor = ''; });
  });
}

// Only a record's own address is offered: a delete goes back to its list, and "Saved" would be wrong there.
const RECORD = /^[^?]*\/[0-9a-f]{8}-[0-9a-f-]{27}(\?|$)/;
export function leftBehind(href: string): void {
  if (RECORD.test(href)) setSaved(href);
}

/** Mounted once, in the root layout, ahead of the page. */
export function SavedLink() {
  const href = useSyncExternalStore(subscribe, () => saved, () => '');
  const path = usePathname();
  const line = useRef<HTMLDivElement>(null);
  // The page it was on screen on, if it has been.
  const seenOn = useRef<string | null>(null);
  useEffect(() => { seenOn.current = null; }, [href]);
  useEffect(() => {
    if (href === '') return;
    if (href.split('?')[0] === path || (seenOn.current !== null && seenOn.current !== path)) { setSaved(''); return; }
    const watch = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) seenOn.current = path; });
    watch.observe(line.current!);
    return () => watch.disconnect();
  }, [href, path]);
  if (href === '') return null;
  return (
    <div ref={line} className="kit-saved-link">
      {/* A click the leave guard cancelled ("stay") keeps the link. */}
      <Link href={href} onClick={(e) => { if (!e.defaultPrevented) setSaved(''); }}>{t('kit.form.openSaved')}</Link>
      <button type="button" onClick={() => setSaved('')}>{t('kit.dialog.close')}</button>
    </div>
  );
}
