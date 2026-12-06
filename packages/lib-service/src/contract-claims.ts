// Supplier warranty claims (ADR-011 §10; W12 RAD-191), re-exported by contract.ts: a fitted part of a warranty job claimed back from its
// supplier, and the supplier's credit note booked against the claim. All under warranty_claims:write. Like every contract file it
// imports only zod and lib-common (D5).
import { dateString, idString, moneyString, sessionContract, unitPriceString } from '@radcore/lib-common';
import { z } from 'zod';

const CLAIM_STATUSES = ['open', 'credited', 'cancelled'] as const;

/** GET /warranty-claims/claimable: each fitted part of a warranty job with how many of it can still be claimed, the job's number first. */
export const listClaimableParts = sessionContract('GET', '/warranty-claims/claimable', 'warranty_claims:write', {
  input: z.object({}),
  output: z.object({ parts: z.array(z.object({ jobId: idString(), number: z.string().nullable(), jobPartId: idString(), sku: z.string(), name: z.string(),
    fitted: z.number().int(), left: z.number().int() })) }),
});

const claimLine = z.object({ jobPartId: idString(), count: z.number().int().min(1).max(99) });
const DB_ERRORS = { '23505:ux_warranty_claim_lines_part': { code: 'part_twice', message: 'A claim names a part once' } } as const;

/** POST /warranty-claims: a claim on a supplier for fitted parts of warranty jobs, each at most the quantity fitted less what other claims
 * took (`over_fitted`). */
export const createWarrantyClaim = sessionContract('POST', '/warranty-claims', 'warranty_claims:write', {
  input: z.object({ supplierId: idString(), notes: z.string().trim().max(500).nullable(), lines: z.array(claimLine).min(1).max(50) }),
  output: z.object({ id: idString() }),
  errors: ['not_a_supplier', 'unknown_party', 'overseas_services_only', 'not_fitted', 'not_warranty', 'over_fitted', 'part_twice'], dbErrors: DB_ERRORS,
});

/** POST /warranty-claims/:id/cancel: an open claim given up, so its quantities can be claimed again. */
export const cancelWarrantyClaim = sessionContract('POST', '/warranty-claims/:id/cancel', 'warranty_claims:write', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['wrong_status'],
});

const CREDIT_DB_ERRORS = { '23505:ux_supplier_credits_note': { code: 'duplicate_credit_note', message: 'This supplier’s credit note with that number is already booked' } } as const;
/** POST /warranty-claims/:id/credit: the supplier's credit note booked from its own number, date and file (kind `supplier_credit`), a rate for
 * each claim line. Posts Dr Creditors, Cr Cost of Goods Sold and the input GST reversed (ADR-011 §10), dated `businessDate`. */
export const bookClaimCredit = sessionContract('POST', '/warranty-claims/:id/credit', 'warranty_claims:write', {
  input: z.object({ id: idString(), businessDate: dateString(), noteNumber: z.string().trim().min(1).max(40), noteDate: dateString(), fileId: idString(),
    rates: z.array(z.object({ jobPartId: idString(), rate: unitPriceString() })).min(1).max(50) }),
  output: z.object({ total: moneyString() }),
  errors: ['wrong_status', 'rates_mismatch', 'date_before_source', 'not_a_supplier', 'overseas_services_only', 'unknown_party', 'unknown_item', 'wrong_file_kind', 'not_ready', 'upload_refused', 'no_gst_rate', 'company_profile_incomplete',
    'year_not_open', 'period_locked', 'month_filed', 'series_full', 'account_inactive', 'duplicate_credit_note'], dbErrors: CREDIT_DB_ERRORS,
});

/** GET /warranty-claims: the claims newest first, each with its lines and, once booked, its credit. shortcut: the newest 200 and no paging; a
 * workshop's claims in a year are far fewer, page it when they aren't. */
export const listWarrantyClaims = sessionContract('GET', '/warranty-claims', 'warranty_claims:write', {
  input: z.object({ status: z.enum(CLAIM_STATUSES).optional() }),
  output: z.object({ claims: z.array(z.object({
    id: idString(), supplierId: idString(), supplier: z.string(), claimedOn: dateString(), status: z.enum(CLAIM_STATUSES), notes: z.string().nullable(),
    lines: z.array(z.object({ jobPartId: idString(), jobId: idString(), number: z.string().nullable(), sku: z.string(), name: z.string(), count: z.number().int() })),
    credit: z.object({ noteNumber: z.string(), noteDate: dateString(), total: moneyString() }).nullable(),
  })) }),
});
