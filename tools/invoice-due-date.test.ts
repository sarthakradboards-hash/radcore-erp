// RAD-255 (ADR-007 §9) on a real PostgreSQL: an invoice's own due date is read wherever what's overdue is worked out.
// The customer has 365 credit days and the invoice is due on its own day, so it is overdue only where that date is read.
import { ageing, partyReceivable, partyStatement, setCreditTerms, toCollectPage } from '@radcore/lib-accounts';
import { moneyString, quantityString } from '@radcore/lib-common';
import { type Ctx } from '@radcore/lib-platform';
import { createDatabase } from '@radcore/lib-platform/runtime';
import { addInvoice, postInvoiceNow } from '@radcore/lib-sales';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { DATE, invoiceFixture } from './invoice-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];

describe.skipIf(!url || !superUrl)('an invoice’s own due date', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const { inBooks, delivered } = invoiceFixture(db, su);

  /** The party's row of the receivable ageing, whichever page it is on. */
  async function aged(ctx: Ctx, partyId: string) {
    let after: string | undefined;
    do {
      const page = await ageing(ctx, { filter: { side: 'receivable' }, limit: 100, ...(after === undefined ? {} : { after }) });
      const row = page.items.find((r) => r.partyId === partyId);
      if (row !== undefined) return row;
      after = page.next ?? undefined;
    } while (after !== undefined);
    return undefined;
  }

  it('is read by the ageing, To collect, the statement and the credit check', async () => {
    const at = await delivered();
    const out = await inBooks(async (ctx) => {
      await setCreditTerms(ctx, { id: at.partyId, creditDays: 365, creditLimit: moneyString().parse('100000'), reason: 'Test' });
      const { id } = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, dueDate: DATE,
        lines: [{ deliveryLineId: at.deliveryLineId, qty: quantityString().parse('1') }] });
      const { total } = await postInvoiceNow(ctx, { id });
      const row = await aged(ctx, at.partyId);
      let collect: string | undefined;
      let after: string | undefined;
      do {
        const page = await toCollectPage(ctx, { filter: {}, limit: 100, ...(after === undefined ? {} : { after }) });
        collect ??= page.items.find((r) => r.partyId === at.partyId)?.overdue;
        after = page.next ?? undefined;
      } while (after !== undefined && collect === undefined);
      const statement = await partyStatement(ctx, { id: at.partyId, from: DATE, to: DATE });
      const credit = await partyReceivable(ctx, at.partyId, DATE, 365);
      return { total, ageing: row?.notDue, collect, statement: statement.openBills[0]?.due, credit: credit.oldestDue };
    });
    expect(out).toEqual({ total: out.total, ageing: '0.00', collect: out.total, statement: DATE, credit: DATE });
  });
});
