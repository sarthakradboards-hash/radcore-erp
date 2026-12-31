'use client';
// A month box needs its format said only where the browser has none: Firefox and desktop Safari show a text box (RAD-277).
import { useSyncExternalStore } from 'react';

const never = () => () => {};
const isPlain = () => {
  const box = document.createElement('input');
  box.setAttribute('type', 'month');
  return box.type === 'text';
};

export function useMonthHint(hint: string): string | undefined {
  return useSyncExternalStore(never, isPlain, () => false) ? hint : undefined;
}
