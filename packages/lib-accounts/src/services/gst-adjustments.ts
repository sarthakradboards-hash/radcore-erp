// A month's 3B adjustments (M5-06, RAD-155; ADR-010 §6): 4(B)(2)'s reversals and 4(D)(1)'s reclaims, entered with a
// reason, changed only while the month's 3B isn't filed. They post with the 3B's settlement (gst-settlement.ts).
//   locks: ADR-009 §7's step 1 FOR SHARE (lockPeriod: the profile, the period lock, the filed-month row), so marking the
//   3B filed, which holds that row FOR UPDATE, waits for an adjustment in flight and sees it, or refuses it after.
import { accountsTx, gstAdjustments } from '@radcore/db/accounts';
import { roundMoney } from '@radcore/lib-common';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { asc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { addGstAdjustment, listGstAdjustments, removeGstAdjustment } from '../contract-gst-adjustments.ts';
import { returnFiled } from './filings.ts';
import { reclaimable, refuseOverReclaim } from './gst-settlement.ts';
import { lockPeriod } from './journal.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;

const filed = (month: string) => new AppError('already_filed', `3B for ${month} is filed: its adjustments can't change`);

/** GET /gst/adjustments. */
export async function gstAdjustmentsOf(ctx: Ctx, { month }: In<typeof listGstAdjustments>): Promise<Out<typeof listGstAdjustments>> {
  const rows = await accountsTx(ctx).select().from(gstAdjustments).where(eq(gstAdjustments.month, `${month}-01`))
    .orderBy(asc(gstAdjustments.createdAt), asc(gstAdjustments.id));
  return { items: rows.map((r) => ({ id: r.id, month: r.month.slice(0, 7), kind: r.kind as 'reversal' | 'reclaim', igst: roundMoney(r.igst),
    cgst: roundMoney(r.cgst), sgst: roundMoney(r.sgst), cess: roundMoney(r.cess), reason: r.reason })), next: null };
}

/** POST /gst/adjustments. */
export async function addAdjustment(ctx: Ctx, a: In<typeof addGstAdjustment>): Promise<Out<typeof addGstAdjustment>> {
  await lockPeriod(ctx);
  if (await returnFiled(ctx, 'gstr3b', a.month)) throw filed(a.month);
  const [row] = await accountsTx(ctx).insert(gstAdjustments).values({ month: `${a.month}-01`, kind: a.kind, igst: a.igst, cgst: a.cgst, sgst: a.sgst,
    cess: a.cess, reason: a.reason }).returning({ id: gstAdjustments.id });
  if (row === undefined) throw new Error('The adjustment was not saved');
  // A reclaim no more than the filed months reversed and haven't reclaimed (auditor-2 on #518): judged with this one in.
  if (a.kind === 'reclaim') refuseOverReclaim(await reclaimable(ctx, a.month));
  return row;
}

/** DELETE /gst/adjustments/:id. */
export async function removeAdjustment(ctx: Ctx, { id }: In<typeof removeGstAdjustment>): Promise<Out<typeof removeGstAdjustment>> {
  await lockPeriod(ctx);
  const tx = accountsTx(ctx);
  const [a] = await tx.select({ month: gstAdjustments.month }).from(gstAdjustments).where(eq(gstAdjustments.id, id)).limit(1);
  // Not row-locked: the filed-month row lockPeriod holds FOR SHARE already keeps the filing out until this commits.
  if (a === undefined) throw new AppError('not_found', 'There’s no such adjustment');
  if (await returnFiled(ctx, 'gstr3b', a.month.slice(0, 7))) throw filed(a.month.slice(0, 7));
  await tx.delete(gstAdjustments).where(eq(gstAdjustments.id, id));
  return {};
}
