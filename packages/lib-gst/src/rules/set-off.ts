// GSTR-3B 6.1's set-off (M5-06, RAD-155; ADR-010 §7; CA-14; sections 49, 49A, 49B): the month's tax by head paid from
// the credit available by head, then cash. Pure and computed, never typed: a person can't change it. The order uses all
// the IGST credit before any other and leaves as little cash as the rules allow; CGST credit never pays SGST, nor the
// reverse, cess credit pays cess only, and reverse-charge tax is cash only.
import { Decimal, dec, roundMoney, type Money } from '@radcore/lib-common';

type Head = 'igst' | 'cgst' | 'sgst' | 'cess';
export type ByHead = Record<Head, Money>;
type Work = Record<Head, Decimal>;

/** 6.1: what each credit head paid of each tax head, the cash by head (reverse charge's included), and the credit left. */
export type SetOff = { paid: Record<Head, ByHead>; cash: ByHead; carried: ByHead };

const work = (x: ByHead): Work => ({ igst: dec(x.igst), cgst: dec(x.cgst), sgst: dec(x.sgst), cess: dec(x.cess) });
const money = (x: Work): ByHead => ({ igst: roundMoney(x.igst), cgst: roundMoney(x.cgst), sgst: roundMoney(x.sgst), cess: roundMoney(x.cess) });
const none = (): Work => ({ igst: dec('0'), cgst: dec('0'), sgst: dec('0'), cess: dec('0') });

/** ADR-010 §7's steps 1 to 7, over the month's `liability` (forward charge), `reverseCharge` tax and `credit` available. */
export function setOff(o: { liability: ByHead; reverseCharge: ByHead; credit: ByHead }): SetOff {
  const owed = work(o.liability);
  const credit = work(o.credit);
  const paid: Record<Head, Work> = { igst: none(), cgst: none(), sgst: none(), cess: none() };
  const use = (from: Head, to: Head, upTo?: Decimal) => {
    const amount = Decimal.min(credit[from], owed[to], upTo ?? owed[to]);
    if (amount.lte(0)) return;
    credit[from] = credit[from].minus(amount);
    owed[to] = owed[to].minus(amount);
    paid[from][to] = paid[from][to].plus(amount);
  };
  // 1. IGST credit against IGST.
  use('igst', 'igst');
  // 2. What's left of it against CGST, then SGST, each first up to what its own credit can't cover, then any more.
  for (const h of ['cgst', 'sgst'] as const) use('igst', h, Decimal.max(owed[h].minus(credit[h]), dec('0')));
  for (const h of ['cgst', 'sgst'] as const) use('igst', h);
  // 3. CGST credit against CGST, SGST credit against SGST.
  use('cgst', 'cgst');
  use('sgst', 'sgst');
  // 4. What's left of CGST credit against IGST still owed, then SGST credit.
  use('cgst', 'igst');
  use('sgst', 'igst');
  // 5. Cess credit against cess only.
  use('cess', 'cess');
  // 6 and 7. Reverse-charge tax, and the rest, in cash by head; credit left over carries forward.
  const rc = work(o.reverseCharge);
  const cash = { igst: owed.igst.plus(rc.igst), cgst: owed.cgst.plus(rc.cgst), sgst: owed.sgst.plus(rc.sgst), cess: owed.cess.plus(rc.cess) };
  return { paid: { igst: money(paid.igst), cgst: money(paid.cgst), sgst: money(paid.sgst), cess: money(paid.cess) }, cash: money(cash),
    carried: money(credit) };
}
