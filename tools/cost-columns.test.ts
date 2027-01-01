// ADR-001 §7a (RAD-89, auditor-2 on #224): the audit trail keeps an audited column's values as they are, so a cost
// column there is masked for a viewer without cost:read through lib-platform's COST_COLUMNS. A money column audited
// later must be listed as a cost or, with its reason, as not one: this reads every audit trigger's kept columns from
// the database and fails on a numeric one in neither list, so the next cost can't slip into the trail unmasked.
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { COST_COLUMNS } from '../packages/lib-platform/src/audit-trail.ts';

const url = process.env['TEST_DATABASE_URL'];

/** Audited numeric columns that aren't costs, each with why. */
const NOT_COSTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  commissions: { value: 'the sale’s value before GST (agents:read)' },
  items: { weight_kg: 'one unit’s weight in kilograms, not money', min_qty: 'the quantity below which an item is short' },
  estimate_lines: { rate: 'a price quoted to the customer (estimates:read)' },
  discount_limits: { max_percent: 'a role’s discount limit, a percentage (prices:read)' },
  gst_rates: { rate: 'a tax rate' },
  pf_rates: { employee_rate: 'a PF rate', employer_epf_rate: 'a PF rate', employer_eps_rate: 'a PF rate', edli_rate: 'a PF rate', admin_rate: 'a PF rate', wage_ceiling: 'the PF wage ceiling' },
  esic_rates: { employee_rate: 'an ESIC rate', employer_rate: 'an ESIC rate', wage_limit: 'the ESIC wage limit' },
  pt_slabs: { gross_from: 'a slab bound', gross_to: 'a slab bound', amount: 'a professional tax amount, a statutory rate', february_amount: 'a professional tax amount, a statutory rate' },
  lwf_rates: { employee_amount: 'a labour welfare fund amount, a statutory rate', employer_amount: 'a labour welfare fund amount, a statutory rate' },
  channel_stock_pushes: { pushed_qty: 'a quantity pushed to the online store, not an amount of money' },
  channel_payouts: { net: 'what the store paid into the bank, never a cost', fee: 'what the store kept as its fee, an expense and not an item cost' },
  channel_order_refunds: { amount: 'what the store sent back for an order, never a cost' },
  channel_order_payments: { amount: 'what the customer paid the store, a sale price and never a cost', applied_amount: 'how much of that has been set against invoices, never a cost' },
  channel_orders: { shop_total: 'what the shop charged the customer for an online order (online_orders:review)' },
  payment_allocations: { amount: 'money applied to a document (payments:write)' },
  payment_reminders: { outstanding: 'what a party owed when reminded (receivables:read)', overdue: 'what of it was overdue (receivables:read)' },
  credit_applications: { amount: 'a credit applied to a document (payments:write)' },
  // tools/allocations-routes.test.ts's fixture document, there only while that file runs.
  t_route_invoices: { total: 'a test fixture’s document total' },
  payments: { amount: 'money a party paid or was paid (payments:write)', tds: 'tax the party held back (payments:write)' },
  transfers: { amount: 'money moved between our own accounts (payments:write)' },
  bank_statement_lines: { amount: 'a line of the bank’s own statement (bank:read)', balance: 'the bank’s running balance (bank:read)' },
  parties: { credit_limit: 'a customer’s credit terms (parties:read, set with parties:manage)' },
  leads: { value: 'a lead’s expected deal value, what it might sell for (leads:read)', score: 'a lead’s score, 0 to 100' },
  price_list_rates: { rate: 'a selling price (prices:read)' },
  stock_movements: { qty: 'a quantity' },
  assets: { value: 'what the asset register says an asset is worth, not an item’s cost (assets:setup; ADR-012 §5)' },
  // A purchase order's (RAD-136): its quantities and tax rates. Its rates, values, tax and totals are costs since RAD-232
  // (COST_COLUMNS).
  purchase_order_lines: { qty: 'a quantity', gst_rate: 'a tax rate' },
  purchase_orders: { fx_rate: 'a rate of exchange, the market’s and not our price' },
  purchase_order_limits: { max_total: 'a role’s PO limit (purchasing:read)' },
  // A goods receipt's (RAD-137): quantities; the PO rates its goods came in at and their values are costs (COST_COLUMNS).
  goods_receipt_lines: { received: 'a quantity', accepted: 'a quantity', rejected: 'a quantity' },
  // TDS rates by section and date (RAD-158): the law's figures, under tds:read.
  tds_deposits: { amount: 'TDS paid by a challan (payments:write)' },
  statutory_payments: { amount: 'PF, ESIC, PT, LWF or salary TDS paid over (payroll:pay)' },
  gst_payments: { igst: 'GST paid into the portal (payments:write)', cgst: 'GST paid into the portal (payments:write)',
    sgst: 'GST paid into the portal (payments:write)', cess: 'GST paid into the portal (payments:write)', amount: 'GST paid into the portal (payments:write)' },
  gst_adjustments: { igst: '3B credit reversed or reclaimed (gst:file)', cgst: '3B credit reversed or reclaimed (gst:file)',
    sgst: '3B credit reversed or reclaimed (gst:file)', cess: '3B credit reversed or reclaimed (gst:file)' },
  payment_tds: { expected: 'the TDS typed as a check on a payment (payments:write)' },
  tds_deductions: { base: 'a booking’s TDS base (tds:read)', rate: 'a tax rate', amount: 'TDS deducted (tds:read)' },
  tds_rates: { rate: 'a tax rate', rate_no_pan: 'a tax rate', single_limit: 'a limit in the law (tds:read)', yearly_limit: 'a limit in the law (tds:read)' },
  // Vyapar's open documents (RAD-166): what a party owes or is owed and what Vyapar billed, under reports:read.
  opening_invoices: { total: 'what a customer still owes (reports:read)' },
  opening_receipts: { total: 'a customer’s unapplied money (reports:read)' },
  opening_payments: { total: 'a supplier’s unapplied money (reports:read)' },
  opening_invoice_lines: { gst_rate: 'a tax rate', taxable: 'a sale’s value (reports:read)', tax: 'its tax (reports:read)' },
  opening_bill_lines: { gst_rate: 'a tax rate' },
  // An expense's (RAD-152): the supplier's bill as printed and the credit claimed, under expenses:read.
  expenses: { stated_total: 'the total the supplier’s bill states (expenses:read)', total: 'what the supplier is owed (expenses:read)', tds: 'the TDS an expense held back (expenses:read)' },
  expense_lines: { taxable: 'a line’s value (expenses:read)', gst_rate: 'a tax rate', cgst: 'tax on a line (expenses:read)',
    sgst: 'tax on a line (expenses:read)', igst: 'tax on a line (expenses:read)', credit_cgst: 'input credit a line claimed (expenses:read)',
    credit_sgst: 'input credit a line claimed (expenses:read)', credit_igst: 'input credit a line claimed (expenses:read)',
    rcm_cgst: 'reverse-charge tax on a line (RAD-153, expenses:read)', rcm_sgst: 'reverse-charge tax on a line (RAD-153, expenses:read)',
    rcm_igst: 'reverse-charge tax on a line (RAD-153, expenses:read)' },
  // A bill's lines: quantities and tax rates; what the supplier billed, its tax and what it cleared are costs (COST_COLUMNS, RAD-232).
  purchase_bill_lines: { qty: 'a quantity', revalued_qty: 'a quantity', gst_rate: 'a tax rate' },
  // A supplier return's (RAD-140): quantities and tax rates; its values and its debit note's amounts are costs (COST_COLUMNS, RAD-232).
  supplier_return_debits: { qty: 'a quantity', gst_rate: 'a tax rate' },
  // A supplier's credit note (RAD-191): its value at its own rates and the tax it reverses, under purchasing:read as a debit note's are.
  supplier_credits: { taxable: 'a credit note’s value (purchasing:read)', cgst: 'tax on a credit note (purchasing:read)', sgst: 'tax on a credit note (purchasing:read)',
    igst: 'tax on a credit note (purchasing:read)', round_off: 'a credit note’s round-off (purchasing:read)', total: 'a credit note’s total (purchasing:read)' },
  supplier_credit_lines: { qty: 'a quantity', rate: 'the note’s rate (purchasing:read)', gst_rate: 'a tax rate', taxable: 'a line’s value (purchasing:read)',
    cgst: 'tax on a line (purchasing:read)', sgst: 'tax on a line (purchasing:read)', igst: 'tax on a line (purchasing:read)', line_total: 'a line’s total (purchasing:read)' },
  supplier_return_lines: { qty: 'a quantity', unbilled_qty: 'a quantity' },
  // A quote's and an order's amounts, frozen when sent or confirmed (RAD-112): what was offered, its tax and round-off;
  // a line's, what was offered or ordered, at its selling rate and tax (sales:read).
  sales_quotes: { taxable: 'a selling value (sales:read)', cgst: 'tax quoted (sales:read)', sgst: 'tax quoted (sales:read)',
    igst: 'tax quoted (sales:read)', round_off: 'the round-off to the rupee (sales:read)', total: 'what the party is offered (sales:read)' },
  sales_orders: { paid_online: 'what the customer paid at the shop’s checkout (sales:read)', taxable: 'a selling value (sales:read)', cgst: 'tax quoted (sales:read)', sgst: 'tax quoted (sales:read)',
    igst: 'tax quoted (sales:read)', round_off: 'the round-off to the rupee (sales:read)', total: 'what the party is offered (sales:read)',
    override_after: 'what the party would owe when its override was approved (sales:override)' },
  sales_quote_lines: { qty: 'a quantity', rate: 'a selling price (sales:read)', discount_percent: 'a discount, a percentage',
    gst_rate: 'a tax rate', taxable: 'a selling value (sales:read)', cgst: 'tax quoted (sales:read)',
    sgst: 'tax quoted (sales:read)', igst: 'tax quoted (sales:read)', line_total: 'a selling value with tax (sales:read)' },
  sales_order_lines: { qty: 'a quantity', rate: 'a selling price (sales:read)', discount_percent: 'a discount, a percentage',
    list_rate: 'a list price (prices:read)', gst_rate: 'a tax rate', taxable: 'a selling value (sales:read)', cgst: 'tax quoted (sales:read)',
    sgst: 'tax quoted (sales:read)', igst: 'tax quoted (sales:read)', line_total: 'a selling value with tax (sales:read)' },
  stock_movement_batches: { qty: 'a quantity' },
  deliveries: { override_after: 'what the party would owe when its override was approved (sales:override)' },
  // A delivery's or return's line (RAD-112): how many went or came back, and what they sold for (sales:read).
  delivery_lines: { qty: 'a quantity', taxable: 'a selling value (sales:read)', gst: 'the GST on a selling value (sales:read)' },
  delivery_return_lines: { qty: 'a quantity', taxable: 'a selling value (sales:read)', gst: 'the GST on a selling value (sales:read)' },
  // An invoice and its lines (RAD-113): what was billed, its tax and round-off (sales:read). Only a line's cost is a cost.
  invoices: { taxable: 'a selling value (sales:read)', cgst: 'tax charged (sales:read)', sgst: 'tax charged (sales:read)',
    igst: 'tax charged (sales:read)', cess: 'tax charged (sales:read)', round_off: 'the round-off to the rupee (sales:read)',
    total: 'what the party owes on it (sales:read)', override_after: 'what the party would owe when its override was approved (sales:override)' },
  invoice_lines: { qty: 'a quantity', rate: 'a selling price (sales:read)', discount_percent: 'a discount, a percentage',
    list_rate: 'a list price (prices:read)',
    gst_rate: 'a tax rate', taxable: 'a selling value (sales:read)', cgst: 'tax charged (sales:read)', sgst: 'tax charged (sales:read)',
    igst: 'tax charged (sales:read)', cess_ad_valorem: 'tax charged (sales:read)', cess_per_unit_amount: 'tax charged (sales:read)',
    line_total: 'a selling value with tax (sales:read)', delivery_taxable: 'a selling value (sales:read)',
    delivery_gst: 'the GST on a selling value (sales:read)' },
  // A credit note and its lines (RAD-114): what was credited and refunded, its tax and round-off (sales:read). Only a
  // line's cost, the goods back at what they went out at, is a cost.
  credit_notes: { refund_amount: 'a refund to the party (sales:read)', taxable: 'a selling value (sales:read)', cgst: 'tax credited (sales:read)',
    sgst: 'tax credited (sales:read)', igst: 'tax credited (sales:read)', round_off: 'the round-off to the rupee (sales:read)',
    total: 'what the party is credited (sales:read)' },
  credit_note_lines: { qty: 'a quantity', taxable: 'a selling value (sales:read)', gst_rate: 'a tax rate', cgst: 'tax credited (sales:read)',
    sgst: 'tax credited (sales:read)', igst: 'tax credited (sales:read)', line_total: 'a selling value with tax (sales:read)' },
  // What marketing spent on a campaign or source (RAD-110): it feeds cost per lead only (campaigns:read), never the books.
  ad_spend: { amount: 'marketing spend (campaigns:read)' },
  // Stock documents' quantities (RAD-141); their values are costs (COST_COLUMNS).
  stock_transfer_lines: { qty: 'a quantity' },
  stock_count_lines: { found: 'a quantity', book: 'a quantity', difference: 'a quantity' },
  stock_adjustment_lines: { qty: 'a quantity' },
  // Opening stock's quantities (RAD-162); their values are costs (COST_COLUMNS).
  opening_balance_lines: { qty: 'a quantity' },
  // An account's opening balance (RAD-162 step 4): what the books hold, which reports:read shows (ADR-009 §13).
  opening_balance_accounts: { debit: 'an account’s balance', credit: 'an account’s balance' },
  // Job work's quantities, and the job worker's charge (RAD-142): the document's own figures (ADR-008 §11).
  job_work_challan_lines: { qty: 'a quantity' },
  job_work_receipt_lines: { made_qty: 'a quantity', used: 'a quantity', back: 'a quantity', lost: 'a quantity',
    charge_rate: 'the job worker’s charge rate (stock:read)', charge: 'the job worker’s charge (stock:read)' },
  job_work_receipts: { charges: 'the job worker’s charges (stock:read)' },
  // The books: who may read them is journal:read's question, which the architect is ruling on (auditor-2 on #224).
  journal_lines: { debit: 'the books (journal:read)', credit: 'the books (journal:read)', signed_amount: 'debit less credit (journal:read)' },
};

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the cost-columns check must run, not skip');
});

describe.skipIf(!url)('audited money columns', () => {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  afterAll(() => pool.end());

  it('are each a cost the audit trail masks, or listed as not a cost (ADR-001 §7a)', async () => {
    // Each audit trigger's arguments: its key columns, then the kept ones, comma-separated (radcore.audit_attach).
    const { rows: triggers } = await pool.query<{ table_name: string; args: string }>(`select c.relname as table_name,
      encode(t.tgargs, 'escape') as args from pg_trigger t join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'radcore' and t.tgname = 'audit_row'`);
    const { rows: numeric } = await pool.query<{ table_name: string; column_name: string }>(`select table_name, column_name
      from information_schema.columns where table_schema = 'radcore' and data_type = 'numeric'`);
    const kept = new Map(triggers
      // Other test files make audited fixture tables of their own (t_…) while this one runs.
      .filter((t) => !t.table_name.startsWith('t_'))
      .map((t) => [t.table_name, new Set((t.args.split('\\000')[1] ?? '').split(',').filter((c) => c !== ''))]));
    const unlisted = numeric
      .filter((c) => kept.get(c.table_name)?.has(c.column_name) === true)
      .filter((c) => !(COST_COLUMNS[c.table_name] ?? []).includes(c.column_name) && NOT_COSTS[c.table_name]?.[c.column_name] === undefined)
      .map((c) => `${c.table_name}.${c.column_name}`);
    expect(unlisted).toEqual([]);
    // And the cost columns are audited ones, so the list names nothing that isn't there.
    expect(Object.entries(COST_COLUMNS).flatMap(([t, cs]) => cs.filter((c) => kept.get(t)?.has(c) !== true).map((c) => `${t}.${c}`)))
      .toEqual([]);
  });
});
