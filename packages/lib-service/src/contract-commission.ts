// An agent's month of commission as a draft purchase bill (D-055; ADR-008 §7c). Imports only zod and lib-common (D5).
import { dateString, idString, moneyString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

const month = () => z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Pick a month');

/** GET /agents/bills (agents:read): for each agent with commission up to the month's end, what's due, what draft and
 * posted bills already hold of it, and what's left to bill; worked as the draft bill works it. */
export const listCommissionBills = sessionContract('GET', '/agents/bills', 'agents:read', {
  input: z.object({ month: month() }),
  output: z.object({ items: z.array(z.object({ partyId: idString(), name: z.string(), due: moneyString({ signed: true }),
    billed: moneyString({ signed: true }), left: moneyString({ signed: true }),
    /** A later month already on a live bill, which covers this one: YYYY-MM. */
    laterMonth: z.string().nullable() })) }),
});

const DB_ERRORS = { '23505:ux_purchase_bills_supplier_invoice':
  { code: 'duplicate_bill', message: 'This supplier’s bill with that number is already entered for that year' } } as const;

/** POST /agents/:partyId/bill (bills:write, and agents:read): everything due to the agent up to the month's end that no
 * live bill holds, as one charge line on a draft. The bill's number and date are the agent's. */
export const draftCommissionBill = sessionContract('POST', '/agents/:partyId/bill', 'bills:write', {
  input: z.object({ partyId: idString(), month: month(),
    supplierInvoiceNumber: z.string().trim().min(1, 'Enter the agent’s bill number').max(40, 'At most 40 characters'),
    supplierInvoiceDate: dateString(), hsn: z.string().regex(/^[0-9]{4}([0-9]{2}){0,2}$/, 'Enter the 4, 6 or 8-digit SAC code') }),
  output: z.object({ id: idString() }),
  errors: ['nothing_to_bill', 'later_month_billed', 'cost_read_needed', 'date_in_future', 'supplier_date_after_bill', 'unknown_party', 'not_a_supplier',
    'duplicate_bill'], dbErrors: DB_ERRORS,
});
