'use client';
import { useEffect } from 'react';

/** Inside a form of the sign-in pages (RAD-277): the cursor starts in its first box. A timer, since the boxes are disabled
 * until the page takes over; in the signed-out dialog there is no .auth-page, and the dialog places the cursor itself. */
export function FocusFirst() {
  useEffect(() => {
    const id = setTimeout(() => document.querySelector<HTMLInputElement>('.auth-page input')?.focus());
    return () => clearTimeout(id);
  }, []);
  return null;
}
