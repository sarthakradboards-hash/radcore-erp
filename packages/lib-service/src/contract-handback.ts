// Hand-back and the steps around it (ADR-011 §2, §5; W8 RAD-187), re-exported by contract.ts: repair done, back to repair,
// hand back unrepaired, cancel and reopen. Like the job card, no price: the bill and payment come in their own part.
// Like every contract file it imports only zod and lib-common (D5).
import { dateString, idString, moneyString, reason, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

// The hand-back bill is lib-sales' quick bill (ADR-011 §6). Its payments and refusals are written out here, since a contract file reaches no
// other library (a lib-sales import would make every route reach it); tools/service-handback-contract.test.ts holds them equal to lib-sales'.
const reference = () => z.string().trim().min(1).max(40);
const payments = z.array(z.discriminatedUnion('method', [
  z.object({ method: z.literal('cash'), amount: moneyString() }),
  z.object({ method: z.literal('card'), amount: moneyString(), approvalCode: reference().optional() }),
  z.object({ method: z.literal('bank'), amount: moneyString(), accountId: idString(), reference: reference().optional() }),
])).max(10);
const BILL_ERRORS = ['account_inactive', 'approval_code_required', 'backdate_owner_only', 'batches_mismatch', 'buyer_details_required', 'cash_over_limit', 'company_profile_incomplete', 'counter_customer_only', 'date_before_source', 'date_in_future', 'document_not_posted', 'exceeds_document', 'exceeds_payment', 'invoice_too_late', 'location_inactive', 'looks_like_card_number', 'mixed_condition', 'month_filed', 'needs_override', 'no_estimate', 'no_gst_rate', 'no_payment_amount', 'not_a_customer', 'not_enough_stock', 'batch_short', 'not_money_account', 'not_on_source', 'not_serialised', 'other_party', 'over_quantity', 'overpaid', 'period_locked', 'place_not_sellable', 'qty_not_positive', 'quantity_too_precise', 'quick_bill_held', 'serial_twice', 'series_full', 'unit_batch', 'unit_damaged', 'unit_held', 'units_mismatch', 'unknown_account', 'unknown_item', 'unknown_location', 'unknown_party', 'use_job', 'version_changed', 'walk_in_pays_in_full', 'wrong_status', 'year_not_open',
  'not_approved', 'parts_not_fitted', 'places_not_set'] as const;
const HELD = ['bill_held', 'not_held'] as const;
const invoice = z.object({ id: idString(), number: z.string() });
const sold = z.object({ order: invoice, delivery: invoice, invoice, receipts: z.array(invoice), total: moneyString(), paid: moneyString(), left: moneyString() });

/** POST /jobs/:id/repair-done (jobs:work, at the person's scope): the job goes from `repair` to `ready`, repaired. */
export const markRepairDone = sessionContract('POST', '/jobs/:id/repair-done', 'jobs:work', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status', 'parts_not_fitted'],
});

/** POST /jobs/:id/back-to-repair (jobs:work, at the person's scope): `ready` back to `repair`, with the reason (it failed the test at hand-back). */
export const sendBackToRepair = sessionContract('POST', '/jobs/:id/back-to-repair', 'jobs:work', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['wrong_status', 'bill_held'],
});

/** POST /jobs/:id/change-estimate (jobs:work, at the person's scope): from `repair` or `parts` back to `quote`, with the reason, when an
 * approved part won't be fitted or more is found. The new version is sent and approved again (ADR-011 §7). */
export const changeEstimate = sessionContract('POST', '/jobs/:id/change-estimate', 'jobs:work', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['wrong_status', 'bill_held'],
});

/** POST /jobs/:id/return (jobs:hand_back): a `ready` job that was not repaired is handed back as it came, `returned`, with nothing to pay. */
export const handBackUnrepaired = sessionContract('POST', '/jobs/:id/return', 'jobs:hand_back', {
  input: z.object({ id: idString(), businessDate: dateString().optional(), payments }),
  output: z.object({ invoice: invoice.nullable() }),
  errors: [...BILL_ERRORS, 'was_repaired', 'bill_held'],
});

/** POST /jobs/:id/bill-again (jobs:hand_back, and invoices:write): a handed-back job whose invoice was cancelled is invoiced again, the same
 * delivery whole, so it has one live invoice (`already_billed` while it has one). Payments are taken on the new invoice as on any. */
export const billJobAgain = sessionContract('POST', '/jobs/:id/bill-again', 'jobs:hand_back', {
  input: z.object({ id: idString(), businessDate: dateString() }),
  output: z.object({ invoice, total: moneyString() }), errors: [...BILL_ERRORS, 'already_billed'],
});

/** POST /jobs/:id/hand-back (jobs:hand_back, and the quick bill's keys): a `ready` job that was repaired goes `handed_back`, billed from its
 * approved estimate (parts fitted at their rates, service lines, warranty lines at 0) and paid as the customer pays now. */
export const handBackRepaired = sessionContract('POST', '/jobs/:id/hand-back', 'jobs:hand_back', {
  input: z.object({ id: idString(), businessDate: dateString(), payments }),
  output: sold, errors: [...BILL_ERRORS, 'not_repaired', 'bill_held'],
});

/** POST /jobs/:id/bill/hold (jobs:hand_back, and the quick bill's keys): the hand-back bill, held for an approval as the counter's quick bill is
 * (`sales:override`, never the requester), planned payments and all. The job stays `ready` and refuses its other moves (`bill_held`) until the bill is
 * completed or dropped. A bill that needs none is `no_override_needed`: hand the job back. */
export const holdBill = sessionContract('POST', '/jobs/:id/bill/hold', 'jobs:hand_back', {
  input: z.object({ id: idString(), businessDate: dateString(), payments }),
  output: z.object({ status: z.literal('pending_override'), orderId: idString(), approvalId: idString(), versionHash: z.string() }),
  errors: [...BILL_ERRORS, 'bill_held', 'no_override_needed'],
});

/** POST /jobs/:id/bill/complete (jobs:hand_back, and the quick bill's keys): the held bill once approved, sold as held (planned payments taken, each
 * card with its approval code, in order), and the job handed back (`returned` if it was not repaired). A balance that grew since is `version_changed`: drop it. */
export const completeJobBill = sessionContract('POST', '/jobs/:id/bill/complete', 'jobs:hand_back', {
  input: z.object({ id: idString(), businessDate: dateString(), approvalCodes: z.array(reference()).max(10) }),
  output: sold, errors: [...BILL_ERRORS, ...HELD],
});

/** POST /jobs/:id/bill/drop (jobs:hand_back): the held bill thrown away, a pending request with it, so the job can be billed another way. */
export const dropBill = sessionContract('POST', '/jobs/:id/bill/drop', 'jobs:hand_back', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status', ...HELD],
});

/** POST /jobs/:id/cancel (jobs:cancel): a job from `diagnosis` to `ready` closed without hand-back, with the reason. */
export const cancelJob = sessionContract('POST', '/jobs/:id/cancel', 'jobs:cancel', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['wrong_status', 'parts_fitted', 'bill_held'],
});

/** POST /jobs/:id/reopen (jobs:cancel): a `returned` or `cancelled` job back to `quote` (diagnosed) or `diagnosis`, with the reason. */
export const reopenJob = sessionContract('POST', '/jobs/:id/reopen', 'jobs:cancel', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['wrong_status'],
});
