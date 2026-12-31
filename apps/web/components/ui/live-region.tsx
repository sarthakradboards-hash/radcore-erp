'use client';

import Link from 'next/link';
import { useSyncExternalStore } from 'react';
import { t } from '../../lib/i18n/index.ts';
import './live-region.css';

// One polite live region per page (A6: "Saved", "Approved" were silent for screen readers in v1).
type Message = { id: number; text: string };

const EMPTY: Message = { id: 0, text: '' };
let current = EMPTY;
const listeners = new Set<() => void>();

// Long enough for a screen reader to queue the message; short enough that it isn't found later as stale text.
const CLEAR_AFTER_MS = 5000;

function set(message: Message): void {
  current = message;
  for (const listener of listeners) listener();
}

/**
 * Says `text` to screen readers, for example `announce('Saved')` after a save succeeds.
 * A modal dialog makes the page's region inert, so dialog content mounts its own <LiveRegion /> (RAD-53).
 */
export function announce(text: string): void {
  const id = current.id + 1;
  set({ id, text });
  setTimeout(() => { if (current.id === id) set({ id, text: '' }); }, CLEAR_AFTER_MS);
}

/** Says `text` once the dialog that did the work has closed, so the page's region, no longer inert, is the one that speaks. */
export const later = (text: string) => setTimeout(() => announce(text), 0);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Where a save the person has already left ended up, offered for long enough to be pressed.
let behind = '';
const LINK_FOR_MS = 15_000;
function setBehind(href: string): void {
  behind = href;
  for (const listener of listeners) listener();
}
// Only a record's own address is offered: a delete goes back to its list, and "Saved" would be wrong there.
const RECORD = /^[^?]*\/[0-9a-f]{8}-[0-9a-f-]{27}(\?|$)/;
export function leftBehind(href: string): void {
  if (!RECORD.test(href)) return;
  setBehind(href);
  setTimeout(() => { if (behind === href) setBehind(''); }, LINK_FOR_MS);
}

/** Mounted once, in the root layout. It is also the "Saved" message in the corner (RAD-207): what is said is shown, for as long as it is held. */
export function LiveRegion() {
  const message = useSyncExternalStore(subscribe, () => current, () => EMPTY);
  const link = useSyncExternalStore(subscribe, () => behind, () => '');
  // A new key replaces the node, so the same text said twice ("Saved", "Saved") is announced twice.
  return (
    <div role="status" className="kit-toast" data-empty={message.text === '' && link === ''}>
      <span key={message.id}>{message.text}</span>
      {/* A click the leave guard cancelled ("stay") keeps the link. */}
      {link === '' ? null : <Link href={link} onClick={(e) => { if (!e.defaultPrevented) setBehind(''); }}>{t('kit.form.openSaved')}</Link>}
    </div>
  );
}
