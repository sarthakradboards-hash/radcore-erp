// Two records of one customer merged (RAD-278 D-073): the other record points at the one kept and is switched off. No
// document, payment or journal line is rewritten, so reports stay per record and undoing is clearing the pointer.
import { accountsTx, parties } from '@radcore/db/accounts';
import type { In, Out } from '@radcore/lib-common';
import { AppError, found, type Ctx } from '@radcore/lib-platform';
import { asc, eq, inArray, or } from 'drizzle-orm';
import type { getPartyMerges, setPartyMerge } from '../contract.ts';
import { owesNothing } from './collect.ts';
import { systemParty } from './parties.ts';

const refuse = (message: string): never => { throw new AppError('merge_refused', message); };
const columns = { id: parties.id, supplier: parties.supplier, systemKey: parties.systemKey, gstin: parties.gstin,
  pan: parties.pan, mergedInto: parties.mergedInto };

/** These records, held `FOR NO KEY UPDATE` in id order, so documents that name them aren't held up. */
async function hold(ctx: Ctx, ids: readonly string[]) {
  const rows = await accountsTx(ctx).select(columns).from(parties).where(inArray(parties.id, [...ids])).orderBy(asc(parties.id))
    .for('no key update');
  return (id: string) => rows.find((r) => r.id === id.toLowerCase()) ?? refuse('There is no such party');
}

/** PUT /parties/:id/merge (parties:manage): the reason was kept by the handler before this runs. */
export async function mergeParty(ctx: Ctx, { id, into }: In<typeof setPartyMerge>): Promise<Out<typeof setPartyMerge>> {
  if (!ctx.can('parties:manage')) throw new AppError('forbidden', 'You can’t merge customers. Ask an admin if you need to.');
  const tx = accountsTx(ctx);
  const row = await hold(ctx, into === null ? [id] : [id, into]);
  const from = row(id);
  if (into === null) {
    if (from.mergedInto === null) refuse('This record isn’t merged');
    await tx.update(parties).set({ mergedInto: null, active: true }).where(eq(parties.id, id));
    return {};
  }
  const kept = row(into);
  if (from.systemKey !== null || kept.systemKey !== null) throw systemParty();
  if (from.id === kept.id) refuse('Choose the other record of this customer');
  if (from.supplier || kept.supplier) refuse('A supplier can’t be merged: TDS limits and duplicate bills are checked for each supplier');
  if (from.gstin !== null) refuse('The record switched off has a GSTIN: keep that one. Two GSTINs are two registrations');
  if (from.pan !== null && kept.pan !== null && from.pan !== kept.pan) refuse('These two have different PANs, so they aren’t one customer');
  const [others] = await tx.select({ id: parties.id }).from(parties).where(eq(parties.mergedInto, id)).limit(1);
  if (from.mergedInto !== null || kept.mergedInto !== null || others !== undefined) {
    refuse('One of these is already part of a merge: undo that first');
  }
  if (!await owesNothing(ctx, from.id)) refuse('The record switched off owes money, or has an unused advance or credit: settle or refund it first');
  await tx.update(parties).set({ mergedInto: kept.id, active: false }).where(eq(parties.id, id));
  return {};
}

/** GET /parties/:id/merged: names only, which aren't personal data. */
export async function partyMerges(ctx: Ctx, { id }: In<typeof getPartyMerges>): Promise<Out<typeof getPartyMerges>> {
  const tx = accountsTx(ctx);
  const me = await found(tx.select({ into: parties.mergedInto }).from(parties).where(eq(parties.id, id)).limit(1), 'There is no such party');
  const rows = await tx.select({ id: parties.id, name: parties.name, into: parties.mergedInto }).from(parties)
    .where(or(eq(parties.mergedInto, id), me.into === null ? undefined : eq(parties.id, me.into))).orderBy(asc(parties.name), asc(parties.id));
  const named = rows.map(({ id: at, name }) => ({ id: at, name }));
  return { into: named.find((r) => r.id === me.into) ?? null, from: named.filter((r) => r.id !== me.into) };
}
