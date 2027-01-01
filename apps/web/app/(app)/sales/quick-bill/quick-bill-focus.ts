// Where the cursor goes and stays on the bill screens.
import { flushSync } from 'react-dom';

/** Takes a line or a payment away and puts the cursor on the first of these still there, not on the page's body. */
export function removeThen(from: Element, remove: () => void, next: string[]) {
  const form = from.closest('form');
  flushSync(remove);
  next.map((s) => form?.querySelector<HTMLElement>(s)).find((e) => e)?.focus();
}
