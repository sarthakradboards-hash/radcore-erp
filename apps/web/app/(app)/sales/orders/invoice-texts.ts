// An order's sections and notes carried to the invoice made from some of its deliveries (RAD-228). The invoice bills a
// choice of the order's lines, so a text goes in front of the first billed line that follows it (after as many billed
// lines as come at or before its place on the order); the person keeps, edits or drops it on the draft. A section none of
// whose lines are billed here is left out with the notes under it (notes before the first section stay), so a part
// invoice has no empty heading; the lines billed later bring it along then.
import type { SavedText } from '../text-rows.tsx';

type Picked = { deliveryLineId: string; qty: string; orderLineNo: number };

export function carryTexts(picked: readonly Picked[], texts: readonly SavedText[]) {
  // With texts to place, the lines follow the order's own sequence; without, they stay as the deliveries had them.
  const lines = texts.length === 0 ? [...picked] : picked.toSorted((a, b) => a.orderLineNo - b.orderLineNo);
  const billed = (from: number, to: number) => lines.some((l) => l.orderLineNo > from && l.orderLineNo <= to);
  let under = true; // whether the section the next note sits under stays
  const kept = texts.filter((x, i) => {
    if (x.kind === 'note') return under;
    const next = texts.slice(i + 1).find((y) => y.kind === 'section');
    return (under = billed(x.afterLine, next?.afterLine ?? Infinity));
  });
  return {
    lines: lines.map(({ deliveryLineId, qty }) => ({ deliveryLineId, qty })),
    texts: kept.map((x) => ({ ...x, afterLine: lines.filter((l) => l.orderLineNo <= x.afterLine).length })),
  };
}
