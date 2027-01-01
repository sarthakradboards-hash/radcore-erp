// The invoice tests' shared set-up: a posted invoice inside a transaction that is rolled back, and the same transaction
// acting as someone else.
import { randomUUID } from 'node:crypto';
import { quantityString, sightOf, type UnitCondition } from '@radcore/lib-common';
import { AppError, principalId, type Ctx, type Principal, type Settings } from '@radcore/lib-platform';
import { type createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addInvoice, postInvoiceNow } from '@radcore/lib-sales';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { beforeAll } from 'vitest';
import { rawOf } from '../packages/db/src/tx.ts';
import { mayUse } from '../packages/lib-platform/src/scope.ts';
import { takeBooksTurn } from './books-turn.ts';
import { postedDelivery } from './delivered-fixture.ts';
import { owners } from './owner-fixture.ts';

const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156).
export const DATE = '2026-11-15';
export const KEYS = ['sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'invoices:cancel', 'invoices:share', 'parties:write',
  'parties:manage', 'items:write', 'locations:write', 'gst:write', 'company:write', 'cost:read', 'receivables:read', 'receivables:remind'];
export const staff: Principal & { kind: 'user' } = { kind: 'user', userId: randomUUID(), permissions: KEYS };
const q = (s: string) => quantityString().parse(s);
class RolledBack extends Error {}

/** The same transaction, acting as `p`: its key checks, and the principal the audit trail records. Test-only. */
export async function actingAs(ctx: Ctx, p: Principal, settings?: Settings): Promise<Ctx> {
  await rawOf(ctx.tx).execute(sql`select set_config('app.principal', ${principalId(p)}, true)`);
  const can = (permission: string, record?: { owner: string }) => mayUse(p, permission, record);
  const see = (permission: string, record: { owner: string }) => {
    if (!can(permission, record)) throw new AppError('not_found', 'Not found');
  };
  return Object.freeze({ ...ctx, principal: p, can, see, shows: sightOf(p.permissions), ...(settings === undefined ? {} : { settings }) });
}

export function invoiceFixture(db: ReturnType<typeof createDatabase>, su: pg.Pool) {
  beforeAll(() => owners(su, staff));
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const failure = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  /** `fn` in one transaction with the company profile set, then rolled back: what it answers. */
  async function inBooks<R>(fn: (ctx: Ctx) => Promise<R>): Promise<R> {
    let out: R | undefined;
    await run(async (ctx) => {
      // One rolled-back books transaction at a time (RAD-76), under the committed company profile (tools/test-database.ts).
      await takeBooksTurn(ctx);
      out = await fn(ctx);
      throw new RolledBack();
    }).catch((e: unknown) => {
      if (!(e instanceof RolledBack)) throw e;
    });
    return out as R;
  }

  const delivered = (condition?: UnitCondition) => postedDelivery(run, su, DATE, condition);
  type At = Awaited<ReturnType<typeof delivered>>;
  const draft = (ctx: Ctx, at: At) => addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
    lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }], texts: [{ afterLine: 0, kind: 'section', text: 'Scooters' }, { afterLine: 1, kind: 'note', text: 'Thank you' }] });
  const posted = async (ctx: Ctx, at: At) => {
    const { id } = await draft(ctx, at);
    return { id, ...(await postInvoiceNow(ctx, { id })) };
  };
  return { run, failure, inBooks, delivered, draft, posted };
}
