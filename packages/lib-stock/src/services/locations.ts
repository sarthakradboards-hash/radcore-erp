// Locations (RAD-92, M2-14). A master: switched off, never deleted (ADR-005 §3, D-12). Two codes that differ only in
// case or spacing are one code: the database's unique `code_key` decides, and its refusal is answered as code_taken,
// so no check here can race another request.
import { after, locations, searchWords, stockTx } from '@radcore/db/stock';
import { getPartyById } from '@radcore/lib-accounts';
import { type In, type Out } from '@radcore/lib-common';
import { AppError, type Ctx, cursorOf, found, insertOne, pageRows, sortedCursor } from '@radcore/lib-platform';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { addLocation, listLocations, updateLocation } from '../contract.ts';
import { placeOf } from './moves-lines.ts';
import { heldStock } from './items.ts';

const CODE_SORT = { column: 'code', desc: false } as const;

// ux_locations_code_key's refusal, as code_taken; anything else is thrown as it is.
async function sameCodeRefused<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (e) {
    if ((e as { cause?: { constraint?: string } }).cause?.constraint === 'ux_locations_party') {
      throw new AppError('job_worker_has_place', 'This job worker has a job work place already',
        [{ path: ['partyId'], code: 'job_worker_has_place', message: 'Use the job worker’s place' }]);
    }
    if ((e as { cause?: { constraint?: string } }).cause?.constraint === 'ux_locations_code_key') {
      throw new AppError('code_taken', 'Another location already has this code',
        [{ path: ['code'], code: 'taken', message: 'Choose another code' }]);
    }
    throw e;
  }
}

/** GET /stock/locations (locations:read): by code, a page at a time; a page key is the code's key and the id. */
export async function listPlaces(ctx: Ctx, input: In<typeof listLocations>): Promise<Out<typeof listLocations>> {
  const key = cursorOf(sortedCursor(CODE_SORT, z.string().max(20)), input.after);
  const { search, kind, status } = input.filter;
  const rows = await stockTx(ctx).select({ id: locations.id, code: locations.code, name: locations.name, kind: locations.kind,
    active: locations.active, codeKey: locations.codeKey }).from(locations)
    .where(and(
      searchWords([locations.code, locations.name], search),
      kind === undefined ? undefined : eq(locations.kind, kind),
      status === undefined ? undefined : eq(locations.active, status === 'active'),
      after([locations.codeKey, locations.id], key && [key.value, key.id], 'asc'),
    ))
    .orderBy(asc(locations.codeKey), asc(locations.id))
    .limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (last) => ({ ...CODE_SORT, value: last.codeKey, id: last.id }));
  return {
    // The CHECK holds kind to LOCATION_KINDS, and the output check confirms it before commit.
    items: page.map((r) => ({ id: r.id, code: r.code, name: r.name, kind: r.kind as Out<typeof listLocations>['items'][number]['kind'],
      active: r.active })),
    next,
  };
}

/** A job work place names its job worker, an existing party, and no other kind names one (ADR-008 §11). */
async function checkJobWorker(ctx: Ctx, kind: string, partyId: string | null): Promise<void> {
  if (kind === 'job_work' && partyId === null) {
    throw new AppError('job_worker_required', 'A job work place is a job worker’s: name them',
      [{ path: ['partyId'], code: 'job_worker_required', message: 'Choose the job worker' }]);
  }
  if (kind !== 'job_work' && partyId !== null) {
    throw new AppError('not_a_job_work_place', 'Only a job work place names a party',
      [{ path: ['partyId'], code: 'not_a_job_work_place', message: 'Leave the party out' }]);
  }
  if (partyId !== null) {
    await getPartyById(ctx, { id: partyId }).catch((e: unknown) => {
      if (e instanceof AppError && e.code === 'not_found') {
        throw new AppError('unknown_party', 'There is no such party', [{ path: ['partyId'], code: 'unknown_party', message: 'Choose a party' }]);
      }
      throw e;
    });
  }
}

/** No new franchisee place, made or changed into one: a franchise buys its stock (D-053). */
function refuseFranchise(): never {
  throw new AppError('sell_to_franchise', 'A franchise buys its stock, so it has no place of its own here',
    [{ path: ['kind'], code: 'sell_to_franchise', message: 'Choose another kind' }]);
}

/** POST /stock/locations (locations:write). */
export async function addPlace(ctx: Ctx, input: In<typeof addLocation>): Promise<Out<typeof addLocation>> {
  if (input.kind === 'franchisee') refuseFranchise();
  const partyId = input.partyId ?? null;
  await checkJobWorker(ctx, input.kind, partyId);
  const row = await insertOne(sameCodeRefused(stockTx(ctx).insert(locations)
    .values({ code: input.code, name: input.name, kind: input.kind, partyId }).returning({ id: locations.id })));
  return { id: row.id };
}

/** PATCH /stock/locations/:id (locations:write). */
export async function updatePlace(ctx: Ctx, input: In<typeof updateLocation>): Promise<Out<typeof updateLocation>> {
  const { id, confirmStock, ...fields } = input;
  const changes = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
  const tx = stockTx(ctx);
  if (fields.kind !== undefined || fields.partyId !== undefined) {
    // The place as it would be, judged whole: a kind changed to or from job work moves its party with it.
    const now = await found(tx.select({ kind: locations.kind, partyId: locations.partyId }).from(locations).where(eq(locations.id, id))
      .for('update'), 'There is no such location');
    if (fields.kind === 'franchisee' && now.kind !== 'franchisee') refuseFranchise();
    await checkJobWorker(ctx, fields.kind ?? now.kind, fields.partyId === undefined ? now.partyId : fields.partyId);
  }
  if (fields.active === false && confirmStock !== true) {
    const [on] = await tx.select({ active: locations.active }).from(locations).where(eq(locations.id, id));
    const held = on?.active === true ? new Set((await heldStock(ctx, { locationId: id })).map((p) => p.itemId)).size : 0;
    if (held > 0) {
      throw new AppError('stock_held', `This place still holds stock of ${String(held)} ${held === 1 ? 'item' : 'items'}. Press Switch off again to switch it off anyway.`);
    }
  }
  const hit = Object.keys(changes).length === 0
    ? await tx.select({ id: locations.id }).from(locations).where(eq(locations.id, id))
    : await sameCodeRefused(tx.update(locations).set(changes).where(eq(locations.id, id)).returning({ id: locations.id }));
  if (hit.length === 0) throw new AppError('not_found', 'There is no such location');
  return {};
}

/** Refuses a place a document can't move stock at: one that doesn't exist (`unknown_location`), is switched off
 * (`location_inactive`), or, for a document that sells, isn't of a sellable kind (`place_not_sellable`: a demo or
 * rejected unit is moved to a sellable place first, ADR-007 §1), or, where rejects go, isn't of kind `rejected`
 * (`not_a_rejects_place`, a goods receipt's, ADR-008 §6). A stock document calls it before it posts (M3-08 on). `path`
 * names the field the refusal points at. */
export async function checkPlace(ctx: Ctx, id: string, o: { sellable?: boolean; rejects?: boolean; bay?: boolean; path?: string } = {}): Promise<void> {
  const path = o.path ?? 'locationId';
  const place = await placeOf(ctx, id, path, o);
  if (o.sellable === true && !place.sellable) {
    throw new AppError('place_not_sellable', 'Goods are sold only from a sellable place',
      [{ path: [path], code: 'not_sellable', message: 'Move the goods to a sellable place first' }]);
  }
  if (o.rejects === true && place.kind !== 'rejected') {
    throw new AppError('not_a_rejects_place', 'Rejected goods go to a rejects place',
      [{ path: [path], code: 'not_a_rejects_place', message: 'Choose a place of kind Rejected' }]);
  }
}

/** Whether the place is of kind `service_bay` (the service bay setting's check, RAD-185). */
export async function isServiceBay(ctx: Ctx, id: string): Promise<boolean> {
  return (await placeOf(ctx, id, 'id', { bay: true })).kind === 'service_bay';
}
