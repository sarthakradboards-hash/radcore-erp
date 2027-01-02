// What the audit trail says in place of database names and stored values (RAD-277). The rows arrive as the server sends
// them: a mask stays a mask, for the kit's <Pii> to say "Hidden", never its JSON (e2e on #230).
import { asPrice, asWritten, dateString, dec, formatDate, formatMoment, formatMoney, isMasked, type Masked } from '@radcore/lib-common';
import { z } from 'zod';
import { AUDIT_COLUMNS, AUDIT_TABLES } from '../../../../lib/i18n/audit.ts';
import { monthSaid } from '../../../../lib/month.ts';
import { t } from '../../../../lib/i18n/index.ts';

const ACRONYMS = new Set(['gst', 'gstin', 'gstr1', 'gstr3b', 'cgst', 'sgst', 'igst', 'rcm', 'hsn', 'sac', 'tds', 'pan', 'sku', 'po',
  'upi', 'ifsc', 'utr', 'arn', 'irn', 'cin', 'cpin', 'bsr', 'pf', 'eps', 'edli', 'esic', 'lwf', 'pt', 'uan', 'ip', 'url', 'id', 'qc']);
const plain = (name: string) => {
  const text = name.replace(/(?<=[a-z])[A-Z]/g, (c) => `_${c.toLowerCase()}`).split('_').map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w)).join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};
const one = (name: string) => name.replace(/ies$/, 'y').replace(/(ch|ss|us|x)es$/, '$1').replace(/(?<!s|u)s$/, '');

export const tableName = (table: string): string => AUDIT_TABLES[table] ?? plain(one(table));
export const columnName = (column: string): string => AUDIT_COLUMNS[column] ?? plain(column.replace(/(?<=.)_id$/, ''));

// Which numbers are rupees, unit prices or percentages, by column name; tools/audit-words.test.ts holds these to the
// database's own column types. Every other number, quantities too, shows as it is.
const names = (list: string) => new Set(list.split(' '));
const MONEY = names('accepted_value adjustment advance_recovered amount applied_amount approved_total balance base basic cess '
  + 'cess_ad_valorem cess_per_unit_amount cgst charge charges cost credit credit_cgst credit_igst credit_limit credit_sgst debit '
  + 'delivery_gst delivery_taxable employee_amount employer_amount encashment esic_employee esic_employer expected february_amount fee '
  + 'figure gross_from gross_to grni_value gst hra igst jwcb_value line_total lost_value lwf_employee lwf_employer max_total net other_allowances '
  + 'outstanding overdue override_after owed paid_online per_month pf_admin pf_edli pf_employee pf_epf pf_eps pt rcm_cgst rcm_igst '
  + 'rcm_sgst refund_amount rejected_value round_off sgst shop_total signed_amount single_limit stated_total tax taxable tds total '
  + 'unbilled_value used_value value wage_ceiling wage_limit yearly_limit');
const PRICE = names('charge_rate foreign_rate list_rate purchase_price rate');
const PERCENT = names('admin_rate discount_percent edli_rate employee_rate employer_eps_rate employer_epf_rate employer_rate '
  + 'gst_rate max_percent rate_no_pan');
// An agent's `figure` is a percentage on that basis, but the trail holds it as [redacted], so it is never written.
/** Where a name means something else than it does elsewhere. A setting's value is whatever the setting holds. */
const PERCENT_IN = names('gst_rates.rate tds_deductions.rate tds_rates.rate');
const PLAIN_IN = names('settings.value');
// A commission's rate is rupees or a percentage by its basis, and [redacted] in the trail like an agent's figure.
const MONEY_IN = names('commissions.rate');

export function kindOf(table: string, column: string): 'money' | 'price' | 'percent' | null {
  const key = `${table}.${column}`;
  if (PLAIN_IN.has(key)) return null;
  if (PERCENT_IN.has(key) || PERCENT.has(column)) return 'percent';
  if (MONEY_IN.has(key)) return 'money';
  if (PRICE.has(column)) return 'price';
  return MONEY.has(column) ? 'money' : null;
}

const WORDED = names('status kind type mode direction side source op charge credit credit_reason');
// The same names where they aren't coded everywhere: a security event's detail (table ''), and these columns.
const EVENT_WORDED = names('how change reason');
const WORDED_IN = names('jobs.outcome jobs.warranty leads.stage estimates.answered_how test_rides.outcome sessions.ended_reason');
// Codes by the column's ending too (entry_kind, gst_type), and the ones named otherwise.
const CODED_ENDING = /_(kind|type|status|mode)$|^system_key$/;
const WORD = /^[a-z]+(_[a-z0-9]+)*$/;
// As Postgres writes a timestamptz into JSON, with its offset.
const MOMENT = z.iso.datetime({ offset: true });

/** A record the server gave no name: a set-up row's codes in words; an id is left out, anything else reads as itself. */
export const recordKey = (table: string, key: string): string => {
  if (AN_ID.test(key)) return '';
  if (table === 'allocatable_documents') return tableName(key);
  return table === 'posting_rules' ? key.split(',').map(plain).join(', ') : key;
};

/** "an invoice": a record this viewer may not open, or one with no number. */
export const aKind = (table: string): string => {
  const name = tableName(table).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
  // By sound: "a user", "a unit", but "an HSN code".
  return `${/^([aeio]|u(?!ni|se)|[FHLMNRSX][A-Z])/.test(name) ? 'an' : 'a'} ${name}`;
};

// The app's page for a record of a table, where it has one.
const PAGES = new Map(Object.entries({
  invoices: '/sales/invoices', credit_notes: '/sales/credit-notes', deliveries: '/sales/deliveries', delivery_returns: '/sales/delivery-returns',
  sales_quotes: '/sales/quotes', sales_orders: '/sales/orders', vehicle_bookings: '/sales/bookings', purchase_orders: '/purchases/orders',
  goods_receipts: '/purchases/receipts', purchase_bills: '/purchases/bills', supplier_returns: '/purchases/returns',
  import_shipments: '/purchases/shipments',
  expenses: '/accounts/expenses', payments: '/accounts/payments', journal_entries: '/accounts/journal', transfers: '/accounts/transfers',
  jobs: '/workshop/jobs', stock_transfers: '/stock/transfers', stock_counts: '/stock/counts', stock_adjustments: '/stock/adjustments',
  job_work_challans: '/stock/job-work', job_work_receipts: '/stock/job-work/receipts', parties: '/admin/parties', items: '/admin/items',
  price_lists: '/admin/price-lists', leads: '/crm/leads', employees: '/hr/employees',
}));
export const recordHref = (table: string, id: string): string | null => {
  const page = PAGES.get(table);
  return page === undefined ? null : `${page}/${id}`;
};

/** How little a stored value says: a blank least, then one kept hidden. */
export const saysLittle = (v: unknown): number => (v === undefined || v === null || v === '' ? 2 : v === '[redacted]' || isMasked(v) ? 1 : 0);

// A `_key` column is the matching form of the one beside it, so it isn't said twice. These are named otherwise.
const KEY_OF: Readonly<Record<string, string>> = {
  batch_key: 'batch_no', serial_key: 'serial_no', chassis_key: 'chassis_no', supplier_invoice_key: 'supplier_invoice_number',
  note_key: 'note_number',
};
export const repeats = (column: string, changed: object): boolean =>
  column.endsWith('_key') ? (KEY_OF[column] ?? column.slice(0, -4)) in changed
    // The opening row's generated copy of its place, kept for its unique index.
    : column === 'unitless_location_id' && 'location_id' in changed;

const AN_ID = /^(user:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// A stored list or object (a delivery line's picks) as words. Ids inside one aren't looked up, so none is shown.
function listed(table: string, column: string, v: object): string {
  const one = (name: string, x: unknown): string => {
    if (typeof x === 'string' && AN_ID.test(x)) return t('admin.audit.a');
    const said = auditValue(table, name, x);
    return typeof said === 'string' ? said : t('admin.audit.hidden');
  };
  const parts = Array.isArray(v) ? v.map((x) => one(column, x)) : Object.entries(v).map(([k, x]) => {
    const name = k.replace(/(?<=[a-z0-9])[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    return `${columnName(name)}: ${one(name, x)}`;
  });
  return parts.join(Array.isArray(v) ? '; ' : ', ') || t('admin.audit.none');
}

/** One stored value as a person reads it. */
export function auditValue(table: string, column: string, v: unknown): string | Masked {
  if (v === undefined || v === null || v === '') return t('admin.audit.none');
  if (isMasked(v)) return v;
  // What the trail stores in place of personal data and secrets (lib-platform's audit-trail).
  if (v === '[redacted]') return t('admin.audit.hidden');
  if (typeof v === 'boolean') return t(v ? 'admin.audit.yes' : 'admin.audit.no');
  if (typeof v === 'number') {
    const kind = kindOf(table, column);
    if (kind === 'money') return formatMoney(String(v));
    // A rate as ordered is in the supplier's currency, not rupees (D-001): no sign.
    if (column === 'foreign_rate') return asPrice(String(v));
    // A unit price keeps a third paisa place when it has one, which money's two places would round away.
    if (kind === 'price') return dec(String(v)).decimalPlaces() <= 2 ? formatMoney(String(v)) : `₹${asPrice(String(v))}`;
    return kind === 'percent' ? `${asWritten(String(v))}%` : String(v);
  }
  if (typeof v !== 'string') return listed(table, column, v as object);
  if (dateString().safeParse(v).success) return formatDate(v);
  if (MOMENT.safeParse(v).success) return formatMoment(new Date(v));
  // document_table and its like hold a table's name.
  if (column.endsWith('_table') && WORD.test(v)) return tableName(v);
  const coded = WORDED.has(column) || CODED_ENDING.test(column) || WORDED_IN.has(`${table}.${column}`) || (table === '' && EVENT_WORDED.has(column));
  if (coded && WORD.test(v)) return plain(v);
  // Only where a month is kept: an invoice number or a SKU may look like one.
  return column === 'month' || (table === 'settings' && column === 'value') ? monthSaid(v) : v;
}
