'use client';
// The record's own name in the breadcrumb's third place (RAD-208): a detail or edit page says "J-1043" once its record has
// loaded, and the trail shows it where it would show "Details".
import { useEffect, useSyncExternalStore } from 'react';

let current: string | null = null;
const listeners = new Set<() => void>();
const set = (text: string | null) => {
  current = text;
  for (const l of listeners) l();
};

/** Names the page's record in the trail while the page is on screen; null (not loaded yet) leaves "Details". */
export function useCrumb(text: string | null | undefined): void {
  useEffect(() => {
    set(text ?? null);
    return () => set(null);
  }, [text]);
}

export const useCrumbText = (): string | null =>
  useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => current, () => null);
