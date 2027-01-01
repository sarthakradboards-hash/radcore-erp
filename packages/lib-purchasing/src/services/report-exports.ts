// The purchase register's export (D-108; ADR-009 §13): the report's own rows, then its totals, in one page.
import { exportOf, type Ctx, type ExportRow, type ModuleExport } from '@radcore/lib-platform';
import { purchaseRegisterExport } from '../contract.ts';
import { purchaseRegister } from './register.ts';

const DOCUMENT = { bill: 'Bill', debit_note: 'Debit note', credit_note: 'Credit note' } as const;
// The engine masks these columns without cost:read; the service answers them in full.
type Amounts = Awaited<ReturnType<typeof purchaseRegister>>['totals'];
const shown = (x: Amounts[keyof Amounts]) => (typeof x === 'string' ? x : null);
const amounts = (a: Amounts) => ({ Taxable: shown(a.taxable), CGST: shown(a.cgst), SGST: shown(a.sgst), IGST: shown(a.igst),
  'Round-off': shown(a.roundOff), Total: shown(a.total), TDS: shown(a.tds) });

const registerRows = async (ctx: Ctx, filter: { from: string; to: string }) => {
  const r = await purchaseRegister(ctx, filter);
  const rows: ExportRow[] = r.rows.map((x) => ({ Date: x.date, Document: x.reversed ? `${DOCUMENT[x.kind]}, cancelled` : DOCUMENT[x.kind], Number: x.number, Supplier: x.supplierName, GSTIN: x.supplierGstin,
    'Supplier number': x.supplierNumber, 'Supplier date': x.supplierDate, ...amounts(x) }));
  rows.push({ Date: null, Document: 'Total', Number: null, Supplier: null, GSTIN: null, 'Supplier number': null, 'Supplier date': null, ...amounts(r.totals) });
  return { items: rows, next: null };
};

/** lib-purchasing's report exports, for the API's `...defineExport(purchasingReportExports)` and the worker's export job. */
export const purchasingReportExports: readonly ModuleExport[] = [exportOf(purchaseRegisterExport, registerRows)];
