// Where the cursor goes and stays on the bill screens.
import { flushSync } from 'react-dom';

/** Takes a line or a payment away and puts the cursor on the first of these still there, not on the page's body. */
export function removeThen(from: Element, remove: () => void, next: string[]) {
  const form = from.closest('form');
  flushSync(remove);
  next.map((s) => form?.querySelector<HTMLElement>(s)).find((e) => e)?.focus();
}

/** Keeps the box with the cursor above the bar at the foot (its scroll-margin is in quick-bill.css). WebKit doesn't scroll one that is on
 * screen but behind the bar, and the page can change height after any browser's own scroll (a row added, the figures arriving). Only a box
 * reached by keyboard or script, or typed in: a clicked button would move from under the pointer. */
export function keepClearOfBar(bill: HTMLElement | null) {
  if (bill === null) return undefined;
  const clear = () => {
    const box = document.activeElement;
    if (box !== null && bill.contains(box) && box.matches(':focus-visible') && box.closest('.kit-save-bar') === null) box.scrollIntoView({ block: 'nearest' });
  };
  const watch = new ResizeObserver(clear);
  watch.observe(bill);
  const bar = bill.querySelector('.kit-save-bar');
  if (bar !== null) watch.observe(bar);
  bill.addEventListener('focusin', clear);
  return () => { watch.disconnect(); bill.removeEventListener('focusin', clear); };
}
