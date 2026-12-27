// An order's sections and notes carried to the invoice made from some of its deliveries (RAD-228). The invoice bills a
// choice of the order's lines, so a text goes in front of the first billed line that follows it (after as many billed
// lines as come at or before its place on the order); the person keeps, edits or drops it on the draft.
import type { SavedText } from '../text-rows.tsx';

type Picked = { deliveryLineId: string; qty: string; orderLineNo: number };

export function carryTexts(picked: readonly Picked[], texts: readonly SavedText[]) {
  // With texts to place, the lines follow the order's own sequence; without, they stay as the deliveries had them.
  const lines = texts.length === 0 ? [...picked] : picked.toSorted((a, b) => a.orderLineNo - b.orderLineNo);
  return {
    lines: lines.map(({ deliveryLineId, qty }) => ({ deliveryLineId, qty })),
    texts: texts.map((x) => ({ ...x, afterLine: lines.filter((l) => l.orderLineNo <= x.afterLine).length })),
  };
}
