// Import shipments (RAD-278, D-001 slice 3), re-exported by ../contract.ts. A shipment names posted goods receipts of
// overseas orders and lists its costs in rupees; reading one shows them shared over the goods kept: freight by weight, the
// rest by value. It posts nothing.
import { cost, dateString, idString, listInput, listOf, momentString, moneyString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

export const SHIPMENT_COSTS = ['freight', 'duty', 'insurance', 'clearing', 'other'] as const;
const money = () => cost(moneyString());
const costLine = z.object({ kind: z.enum(SHIPMENT_COSTS), amount: moneyString(), note: z.string().trim().max(200).nullable() });

const shipmentIn = z.object({
  businessDate: dateString(),
  /** The bill of lading or airway bill. */
  reference: z.string().trim().min(1, 'Write the bill of lading or airway bill').max(60),
  notes: z.string().trim().max(500).nullable(),
  receiptIds: z.array(idString()).min(1, 'Add at least one goods receipt').max(20, 'At most 20 receipts'),
  costs: z.array(costLine).max(30, 'At most 30 costs'),
});

const header = z.object({ id: idString(), businessDate: dateString(), reference: z.string() });
const shipment = header.extend({
  // What the edit screen sends back, so a save from an earlier read is refused (D-086).
  version: momentString(),
  notes: z.string().nullable(),
  receipts: z.array(z.object({ id: idString(), number: z.string().nullable(), supplierName: z.string(), status: z.string() })),
  costs: z.array(costLine.extend({ amount: money() })),
  /** The goods kept from the posted receipts, each with its share. A share is null where it can't be worked out yet. */
  lines: z.array(z.object({
    receiptNumber: z.string().nullable(), sku: z.string(), name: z.string(), unit: z.string(), qty: z.string(), weight: z.string().nullable(),
    value: money(), freight: money().nullable(), others: money().nullable(),
    /** Value and shares together, over the quantity: what one piece cost to land. */
    each: money().nullable(),
  })),
  /** Items with no weight, which keep freight from being shared. */
  withoutWeight: z.array(z.string()),
});

const ERRORS = ['cost_read_needed', 'date_in_future', 'unknown_receipt', 'receipt_not_posted', 'not_imported', 'receipt_in_shipment', 'receipt_twice',
  'amount_not_positive', 'receipt_cancelled'] as const;

/** Import shipments, newest first, a page at a time; the principal's own where that's their scope. */
export const listImportShipments = sessionContract('GET', '/purchasing/shipments', 'purchasing:read', {
  input: listInput(z.object({})), output: listOf(header),
});
export const getImportShipment = sessionContract('GET', '/purchasing/shipments/:id', 'purchasing:read', {
  input: z.object({ id: idString() }), output: shipment,
});
export const createImportShipment = sessionContract('POST', '/purchasing/shipments', 'bills:write', {
  input: shipmentIn, output: z.object({ id: idString() }), errors: [...ERRORS],
});
export const deleteImportShipment = sessionContract('DELETE', '/purchasing/shipments/:id', 'bills:write', {
  input: z.object({ id: idString() }), output: z.object({}),
});
/** Rewritten whole. */
export const updateImportShipment = sessionContract('PUT', '/purchasing/shipments/:id', 'bills:write', {
  input: shipmentIn.extend({ id: idString(), version: momentString().optional() }), output: z.object({ version: momentString() }),
  errors: [...ERRORS, 'version_changed'],
});
