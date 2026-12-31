// A half-typed date box (RAD-269, RAD-277). It gives its value as empty, which would save as no date: only the box itself
// can tell, so the kit Form asks every one of its own.
import type { KeyboardEvent } from 'react';

/** Whether this date box holds something that isn't a whole date. */
export const isHalf = (box: HTMLInputElement): boolean => box.validity.badInput;

/** The form's date, date-time and month boxes holding something that isn't a whole one. */
export const halfDates = (form: HTMLFormElement | null): HTMLInputElement[] =>
  Array.from(form?.querySelectorAll<HTMLInputElement>('input[type="date"], input[type="datetime-local"], input[type="month"]') ?? [])
    .filter((box) => isHalf(box) && box.name !== '');

/** The form's onKeyDown: Firefox marks a half-typed date as bad only once the box is left, so Enter leaves it first. */
export function enterLeavesDate(e: KeyboardEvent<HTMLFormElement>): void {
  const box = e.target;
  // Not a dialog's form, whose keys reach this one too.
  if (e.key !== 'Enter' || !(box instanceof HTMLInputElement) || !['date', 'datetime-local'].includes(box.type) || box.form !== e.currentTarget) return;
  e.preventDefault();
  box.blur();
  // Back at once: a refusal that marks no box would otherwise leave the keyboard nowhere. A marked one still takes it.
  box.focus();
  e.currentTarget.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
}
