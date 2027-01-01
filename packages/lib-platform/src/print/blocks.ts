// Printouts (RAD-120, RC-152; the architect's ruling): what a document's template lays out. A template turns its
// document into these blocks, plain data, and only render.ts turns blocks into a PDF, so only that file imports the
// PDF library and React. Images are bytes, never URLs (ADR-003 §7).
import type { Look } from '@radcore/lib-common';
import type { Paper } from '../contract/print.ts';
import type { Ctx } from '../ctx.ts';

/** A table row: its cells, or one text across the whole width (a document's section or note, RAD-228). */
export type PrintRow = readonly string[] | { span: string; bold?: boolean };

/** A run of 30 letters with no space is broken there, between whole letters (a Hindi or Kannada conjunct and its vowel signs stay
 * together): the PDF library doesn't break inside a word, so a 500-character one ran off the page (e2e-2 on #736). */
const letters = new Intl.Segmenter();
/** A word's letters. Segmenter ends a Kannada one at its virama (್), so a conjunct is put back together. */
const lettersOf = (word: string) => [...letters.segment(word)].reduce<string[]>((all, { segment }) => {
  if (all.at(-1)?.endsWith('\u0ccd')) all[all.length - 1] += segment;
  else all.push(segment);
  return all;
}, []);
const unbroken = (text: string) => text.replace(/\S{30,}/gu, (word) => lettersOf(word).reduce((out, letter, i) =>
  `${out}${i > 0 && i % 30 === 0 ? '\n' : ''}${letter}`, ''));

/** Item rows with a document's sections and notes among them: each text after item line `afterLine` (0: first), in order. */
export function rowsWithTexts<L>(lines: readonly L[], texts: readonly { afterLine: number; kind: string; text: string }[],
  row: (l: L) => readonly string[]): PrintRow[] {
  const at = (n: number): PrintRow[] => texts.filter((t) => t.afterLine === n).map((t) => ({ span: unbroken(t.text), bold: t.kind === 'section' }));
  return [...at(0), ...lines.flatMap((l, i) => [row(l), ...at(i + 1)])];
}

export type PrintBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'text'; text: string; align?: 'left' | 'center' | 'right'; bold?: boolean; small?: boolean }
  /** Label and value rows: "GSTIN: …", "Place of supply: …". */
  | { kind: 'pairs'; rows: readonly (readonly [label: string, value: string])[] }
  /** `share` is each column's part of the width. A column with `onThermal: false` is left off the 80 mm roll. */
  | { kind: 'table'; columns: readonly { label: string; share: number; align?: 'right'; onThermal?: boolean }[];
    rows: readonly PrintRow[] }
  | { kind: 'totals'; rows: readonly { label: string; value: string; strong?: boolean }[] }
  /** A PNG's bytes, `width` points wide and as tall: a logo. */
  | { kind: 'image'; png: Uint8Array; width: number }
  /** A QR code of `text`, `width` points square: drawn into a PNG inside the print thread (an e-invoice's signed QR,
   * RC-116), never on the api's event loop. */
  | { kind: 'qr'; text: string; width: number }
  | { kind: 'rule' };

/** A printable document, declared by its module: how it's read at the printer's scope, its title, how it lays out. */
export type PrintDef<M> = {
  read(ctx: Ctx, id: string): Promise<M>;
  title(model: M): string;
  layout(model: M, paper: Paper): readonly PrintBlock[];
  /** The records beyond the document whose personal data it prints (its party's address), each logged as a look. */
  looks?(model: M): readonly Look[];
};

/** Each paper in points (1 mm = 72 / 25.4). The 80 mm roll has no fixed height: render.ts works it out. */
export const PAPERS: Readonly<Record<Paper, { width: number; height: number | null; margin: number; fontSize: number }>> = {
  a4: { width: 595.28, height: 841.89, margin: 36, fontSize: 9 },
  // About 4 mm a side, so the text sits in the roll's printable 72 mm (the architect on RAD-120).
  thermal80: { width: 226.77, height: null, margin: 11.34, fontSize: 8 },
};

/** The printing limits (ADR-003 §7): pages a document may have, how long a render may take, a thread's heap. */
export const PRINT_LIMITS = { pages: 50, renderMs: 10_000, heapMb: 256 } as const;
