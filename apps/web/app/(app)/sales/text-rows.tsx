'use client';
// Sections and notes written among a document's lines (RAD-228), as quotes, orders and invoices all do: the rows the
// form holds, the contract's shape they split into, and the fieldset a section or a note is written in.
import type { Issue } from '@radcore/lib-common';
import { textIn } from '@radcore/lib-sales/contract';
import type { ReactNode } from 'react';
import type { UseFieldArrayMove } from 'react-hook-form';
import { z } from 'zod';
import { TextAreaField, TextField } from '../../../components/ui/form/fields.tsx';
import { t } from '../../../lib/i18n/index.ts';

// Counted in characters (code points), as the database counts them, so what the form takes it never refuses.
export const sectionRow = z.object({ kind: z.literal('section'),
  text: z.string().trim().min(1, t('sales.text.required')).refine((s) => [...s].length <= 100, t('sales.section.max')).pipe(textIn.shape.text) });
export const noteRow = z.object({ kind: z.literal('note'), text: z.string().trim().min(1, t('sales.text.required')).pipe(textIn.shape.text) });
export type TextRow = z.input<typeof sectionRow> | z.input<typeof noteRow>;
export type SavedText = z.output<typeof textIn>;

/** Lines as rows (`row` makes each one), with the saved texts each in its place. */
export function rowsAmong<L, R>(lines: readonly L[], texts: readonly SavedText[], row: (l: L) => R): (R | TextRow)[] {
  const at = (n: number): TextRow[] => texts.filter((x) => x.afterLine === n).map((x) => ({ kind: x.kind, text: x.text }));
  return [...at(0), ...lines.flatMap((l, i): (R | TextRow)[] => [row(l), ...at(i + 1)])];
}

/** Puts focus on `selector` once React has redrawn the rows: moving or removing a row would otherwise drop it on the page. */
export const focusSoon = (selector: string) => setTimeout(() => document.querySelector<HTMLElement>(selector)?.focus(), 0);

/** One section or note: its box, and Move up, Move down and Remove. At an end the Move button stays, marked unavailable, so
 * focus never falls off it. `name` is the field array's name, `i` the row, `n` its number among those of its kind. */
export function TextRowFieldset({ name, i, kind, n, count, move, removeAt }: {
  name: string; i: number; kind: 'section' | 'note'; n: string; count: number; move: UseFieldArrayMove; removeAt: (i: number) => void;
}) {
  return (
    <fieldset data-row={i} tabIndex={-1}>
      <legend>{t(`sales.${kind}`, { n })}</legend>
      {kind === 'section'
        ? <TextField name={`${name}.${i}.text`} label={t('sales.section.label')} autoComplete="off" />
        : <TextAreaField name={`${name}.${i}.text`} label={t('sales.note.label')} />}
      <div className="record-add">
        <button type="button" className="kit-button" aria-disabled={i === 0} data-move="up"
          onClick={() => { if (i > 0) { move(i, i - 1); focusSoon(`[data-row="${i - 1}"] [data-move="up"]`); } }}>{t(`sales.${kind}.up`, { n })}</button>
        <button type="button" className="kit-button" aria-disabled={i === count - 1} data-move="down"
          onClick={() => { if (i < count - 1) { move(i, i + 1); focusSoon(`[data-row="${i + 1}"] [data-move="down"]`); } }}>{t(`sales.${kind}.down`, { n })}</button>
        <button type="button" className="kit-button" onClick={() => removeAt(i)}>{t(`sales.${kind}.remove`, { n })}</button>
      </div>
    </fieldset>
  );
}

/** The server counts item lines and texts apart (`lines.n` is the nth item, `texts.n` the nth text) while a form's rows hold
 * both in one array: its issues' paths, put on the rows that carry them. A text's every issue lands on its box. */
export function rowIssues(issues: readonly Issue[], rows: readonly { kind: string }[]): Issue[] {
  const items: number[] = [];
  const texts: number[] = [];
  rows.forEach((r, i) => (r.kind === 'section' || r.kind === 'note' ? texts : items).push(i));
  return issues.map((is) => {
    const [head, n, ...rest] = is.path;
    if (typeof n !== 'number') return is;
    const at = head === 'lines' ? items[n] : head === 'texts' ? texts[n] : undefined;
    return at === undefined ? is : { ...is, path: head === 'lines' ? ['lines', at, ...rest] : ['lines', at, 'text'] };
  });
}

/** A table's rows for a document's lines with its texts among them (RAD-228): a text row has no `line`, and shows in the
 * item column only (`textCell`), a section bold and a note as written. */
export type Entry<L> = { id: string; line?: L; text?: SavedText };
export function withTexts<L extends { id: string }>(lines: readonly L[], texts: readonly SavedText[]): Entry<L>[] {
  const at = (n: number): Entry<L>[] => texts.flatMap((x, k) => (x.afterLine === n ? [{ id: `text-${k}`, text: x }] : []));
  return [...at(0), ...lines.flatMap((l, k): Entry<L>[] => [{ id: l.id, line: l }, ...at(k + 1)])];
}
export const textCell = (x: SavedText | undefined) => (x?.kind === 'section' ? <strong>{x.text}</strong> : <span className="record-note">{x?.text}</span>);
/** A column's cell that is blank on a text row. */
export const onLine = <L,>(f: (l: L) => ReactNode) => (e: Entry<L>): ReactNode => (e.line === undefined ? '' : f(e.line));
