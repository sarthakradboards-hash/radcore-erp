// The rules for a document's sections and notes (RAD-228, RAD-239), one copy for quotes, orders, invoices, purchase orders and bills.
import { AppError } from './errors.ts';

export type TextIn = { afterLine: number; kind: 'section' | 'note'; text: string };

/** A document's sections and notes, each after an item line that exists (0: before the first) and a section of up to 100
 * characters (a note's 500 is the contract's); numbered in the order sent among those at one place. */
export function checkedTexts(texts: readonly TextIn[] | undefined, lineCount: number): (TextIn & { seq: number })[] {
  const next = new Map<number, number>();
  return (texts ?? []).map((t, n) => {
    const bad = t.afterLine > lineCount ? 'afterLine' : t.kind === 'section' && [...t.text].length > 100 ? 'text' : null;
    if (bad !== null) {
      const message = bad === 'text' ? 'A section is at most 100 characters' : 'Put it after a line that exists';
      throw new AppError('invalid_input', message, [{ path: ['texts', n, bad], code: 'invalid', message }]);
    }
    const seq = next.get(t.afterLine) ?? 0;
    next.set(t.afterLine, seq + 1);
    return { ...t, seq };
  });
}

/** The texts a save leaves in place: those sent, or, when none were sent (`undefined`, a caller that knows nothing of texts,
 * as a Shopify edit), the ones the document has, each keeping its position, not its item: the line number it follows
 * (`afterLine`, so a Shopify edit that reorders items leaves it after the same number) or, when the lines were cut below it,
 * the new last line. An empty list removes them. */
export async function resolvedTexts(sent: readonly TextIn[] | undefined, existing: () => Promise<readonly TextIn[]>, lineCount: number) {
  if (sent !== undefined) return checkedTexts(sent, lineCount);
  return checkedTexts((await existing()).map((t) => ({ ...t, afterLine: Math.min(t.afterLine, lineCount) })), lineCount);
}
