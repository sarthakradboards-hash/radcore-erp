import { dec } from '@radcore/lib-common';

/** The count lines that post as a write-off to nothing: the books hold some and the count has 0 (D-030). */
export const writtenOff = <T extends { found: string; book: string }>(lines: readonly T[]) =>
  lines.filter((l) => dec(l.found).isZero() && dec(l.book).gt(0));
