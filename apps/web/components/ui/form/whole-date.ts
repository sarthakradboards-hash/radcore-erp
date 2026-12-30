// A half-typed date box (RAD-269, RAD-271). It gives its value as empty, which would save as no date: only the box itself
// can tell.
import type { KeyboardEvent } from 'react';
import type { z } from 'zod';

/** In a schema's transform: refuses the date box `name` while what's typed in it isn't a whole date. */
export function wholeDate(ctx: z.RefinementCtx, name: string, message: string): void {
  if (typeof document === 'undefined' || document.querySelector<HTMLInputElement>(`input[name="${name}"]`)?.validity.badInput !== true) return;
  ctx.addIssue({ code: 'custom', path: [name], message });
}

/** A date box's onKeyDown: Firefox marks a half-typed date as bad only once the box is left, so Enter leaves it first. */
export function enterLeavesDate(e: KeyboardEvent<HTMLInputElement>): void {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const box = e.currentTarget;
  box.blur();
  // Back at once: a refusal that marks no box would otherwise leave the keyboard nowhere. A marked one still takes it.
  box.focus();
  box.form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
}
