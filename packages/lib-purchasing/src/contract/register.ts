// The purchase register (D-108; ADR-009 §13), re-exported by ../contract.ts. Like every contract file it imports only zod,
// lib-common and other libraries' contract entries (D5).
import { cost, dateString, idString, moneyString, sessionContract } from '@radcore/lib-common';
import { exportContract } from '@radcore/lib-platform/contract';
import { z } from 'zod';

const signed = () => cost(moneyString({ signed: true }));
/** The amounts a row and the totals carry; all costs, masked without cost:read. */
const amounts = z.object({ taxable: signed(), cgst: signed(), sgst: signed(), igst: signed(), roundOff: signed(), total: signed(), tds: signed() });
const dates = z.object({ from: dateString(), to: dateString() });

/** GET /reports/purchase-register (reports:read): the posted purchase bills between two dates, with supplier credit and
 * debit notes as minus rows and each cancellation as a reversal on its date, oldest first, and the range's totals. */
export const purchaseRegisterContract = sessionContract('GET', '/reports/purchase-register', 'reports:read', {
  tx: { readOnly: true, isolation: 'repeatable read' },
  input: dates,
  output: z.object({ from: dateString(), to: dateString(), totals: amounts,
    rows: z.array(amounts.extend({ id: idString(), kind: z.enum(['bill', 'debit_note', 'credit_note']),
      /** The row that takes a cancelled document back, on its cancellation's date. */
      reversed: z.boolean(), supplierName: z.string(),
      supplierGstin: z.string().nullable(),
      /** The supplier's own number and date; a debit note is ours, so it has none. */
      supplierNumber: z.string().nullable(), supplierDate: dateString().nullable(), number: z.string().nullable(), date: dateString() })) }),
  errors: ['from_after_to'],
});

/** POST /purchasing/purchase-register/exports (reports:read): the register's rows, then its totals. */
export const purchaseRegisterExport = exportContract('purchasing.purchase-register', 'reports:read',
  dates.refine((r) => r.from <= r.to, { error: 'The start date is after the end date', path: ['to'] }),
  ['Date', 'Document', 'Number', 'Supplier', 'GSTIN', 'Supplier number', 'Supplier date', 'Taxable', 'CGST', 'SGST', 'IGST', 'Round-off', 'Total', 'TDS'],
  { Taxable: 'cost', CGST: 'cost', SGST: 'cost', IGST: 'cost', 'Round-off': 'cost', Total: 'cost', TDS: 'cost' });
