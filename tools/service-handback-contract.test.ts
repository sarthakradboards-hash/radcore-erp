// RAD-187 (ADR-011 §6): the hand-back contracts write out lib-sales' quick bill's payments and refusals (a contract file reaches no
// other library), so a change there must reach here.
import { createQuickBill } from '@radcore/lib-sales/contract';
import { handBackRepaired, handBackUnrepaired } from '@radcore/lib-service/contract';
import { describe, expect, it } from 'vitest';

describe('the hand-back bill’s contracts', () => {
  it.each([handBackRepaired, handBackUnrepaired])('name every refusal and payment the quick bill does', (c) => {
    // A hand-back sends no `handover` and no `dueDate` (job-bill.ts), so the refusals only those raise never reach it (RAD-255).
    // It names no agent either (D-055), so no refusal of one.
    const unsent = ['sent_needs_customer', 'due_date_out_of_range', 'not_an_agent'];
    expect(createQuickBill.errors.filter((e) => !unsent.includes(e) && !(c.errors as readonly string[]).includes(e))).toEqual([]);
    expect(c.input.shape.payments).toEqual(expect.anything());
    const sample = [{ method: 'cash', amount: '10.00' }, { method: 'card', amount: '5.00', approvalCode: 'A1' }, { method: 'bank', amount: '1.00', accountId: '0190f2b4-6c0a-7000-8000-000000000001', reference: 'U1' }];
    expect(c.input.shape.payments.safeParse(sample).success).toBe(createQuickBill.input.shape.payments.safeParse(sample).success);
    expect(c.input.shape.payments.safeParse([{ method: 'cheque', amount: '1.00' }]).success).toBe(false);
  });
});
