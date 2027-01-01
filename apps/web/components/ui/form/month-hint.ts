'use client';
// A month box needs its format said only where the browser has none: Firefox and desktop Safari show a text box (RAD-277).
import { useSyncExternalStore } from 'react';

const never = () => () => {};
const isPlain = () => {
  const box = document.createElement('input');
  box.setAttribute('type', 'month');
  return box.type === 'text';
};

// False in the server's HTML and while it hydrates: a month typed then is never seen by the screen, so a box of its own
// (not in a kit Form, which does this itself) stays disabled until then.
export const useReady = (): boolean => useSyncExternalStore(never, () => true, () => false);

export function useMonthHint(hint: string): string | undefined {
  return useSyncExternalStore(never, isPlain, () => false) ? hint : undefined;
}
