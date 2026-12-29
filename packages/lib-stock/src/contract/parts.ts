// What the stock documents' contracts share (transfers, counts and adjustments, and job work): a line's picks, its
// item as shown, a cancellation's input, and the refusals a posting can answer. Imports only zod and lib-common (D5).
import { dateString, idString, quantityString, reason } from '@radcore/lib-common';
import { z } from 'zod';

/** What a line moves: a quantity, in the batches it's picked from ("batch unknown" is null), and a serialised item's
 * serials. */
export const batchesIn = z.array(z.object({ batchId: idString().nullable(), qty: quantityString() })).max(50);
export const serialsIn = z.array(z.string().trim().min(1).max(60)).max(1000);
export const lines = <T extends z.ZodType>(line: T) => z.array(line).min(1, 'Add at least one line').max(200, 'At most 200 lines');
export const batchesOut = z.array(z.object({ batchId: idString().nullable(), batchNo: z.string().nullable(), qty: quantityString() }));
/** A line's item as a screen shows it: its SKU and name. */
export const item = { itemId: idString(), sku: z.string(), name: z.string() };
export const lineOut = { id: idString(), lineNo: z.number().int().positive(), ...item };
export const cancelIn = z.object({ id: idString(), businessDate: dateString(), reason: reason() });

// What the stock engine and the ledger refuse as a document posts (ADR-006 §4, §6).
export const POSTING_ERRORS = ['year_not_open', 'period_locked', 'month_filed', 'account_inactive', 'not_enough_stock', 'batch_short', 'batches_mismatch',
  'units_mismatch', 'serial_twice', 'not_serialised', 'unit_held', 'no_estimate'] as const;
// What a document's places and lines are refused for.
export const LINE_ERRORS = ['unknown_location', 'location_inactive', 'use_job', 'unknown_item', 'quantity_too_precise', 'qty_not_positive', 'date_in_future'] as const;
