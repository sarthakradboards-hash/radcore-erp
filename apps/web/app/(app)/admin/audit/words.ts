// What the audit trail says in place of database names and stored values (RAD-277). The rows arrive as the server sends
// them: a mask stays a mask, for the kit's <Pii> to say "Hidden", never its JSON (e2e on #230).
import { asPrice, asWritten, dateString, formatDate, formatMoment, formatMoney, isMasked, type Masked } from '@radcore/lib-common';
import { z } from 'zod';
import { AUDIT_COLUMNS, AUDIT_TABLES } from '../../../../lib/i18n/audit.ts';
import { t } from '../../../../lib/i18n/index.ts';

const ACRONYMS = new Set(['gst', 'gstin', 'gstr1', 'gstr3b', 'cgst', 'sgst', 'igst', 'rcm', 'hsn', 'sac', 'tds', 'pan', 'sku', 'po',
  'upi', 'ifsc', 'utr', 'arn', 'irn', 'cin', 'cpin', 'bsr', 'pf', 'eps', 'edli', 'esic', 'lwf', 'pt', 'uan', 'ip', 'url', 'id', 'qc']);
const plain = (name: string) => {
  const text = name.split('_').map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w)).join(' ');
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
  + 'gross_from gross_to grni_value gst hra igst jwcb_value line_total lost_value lwf_employee lwf_employer max_total net other_allowances '
  + 'outstanding overdue override_after owed paid_online per_month pf_admin pf_edli pf_employee pf_epf pf_eps pt rcm_cgst rcm_igst '
  + 'rcm_sgst refund_amount rejected_value round_off sgst shop_total signed_amount single_limit stated_total tax taxable tds total '
  + 'unbilled_value used_value value wage_ceiling wage_limit yearly_limit');
const PRICE = names('charge_rate list_rate purchase_price rate');
const PERCENT = names('admin_rate discount_percent edli_rate employee_rate employer_eps_rate employer_epf_rate employer_rate '
  + 'gst_rate max_percent rate_no_pan');
/** Where a name means something else than it does elsewhere. A setting's value is whatever the setting holds. */
const PERCENT_IN = names('gst_rates.rate tds_deductions.rate tds_rates.rate');
const PLAIN_IN = names('settings.value');

export function kindOf(table: string, column: string): 'money' | 'price' | 'percent' | null {
  const key = `${table}.${column}`;
  if (PLAIN_IN.has(key)) return null;
  if (PERCENT_IN.has(key) || PERCENT.has(column)) return 'percent';
  if (PRICE.has(column)) return 'price';
  return MONEY.has(column) ? 'money' : null;
}

const WORDED = names('status kind type mode direction side source op charge credit credit_reason');
const WORD = /^[a-z]+(_[a-z0-9]+)*$/;
// As Postgres writes a timestamptz into JSON, with its offset.
const MOMENT = z.iso.datetime({ offset: true });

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
    // A unit price keeps a third paisa place when it has one, which money's two places would round away.
    if (kind === 'price') return Number.isInteger(v * 100) ? formatMoney(String(v)) : `₹${asPrice(String(v))}`;
    return kind === 'percent' ? `${asWritten(String(v))}%` : String(v);
  }
  if (typeof v !== 'string') return JSON.stringify(v);
  if (dateString().safeParse(v).success) return formatDate(v);
  if (MOMENT.safeParse(v).success) return formatMoment(new Date(v));
  return WORDED.has(column) && WORD.test(v) ? plain(v) : v;
}
