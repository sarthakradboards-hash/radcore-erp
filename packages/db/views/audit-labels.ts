// What the audit trail calls a record (RAD-277): each document's number and each master's name, by id, for one lookup
// per page of the trail (ADR-001 §5). lib-platform decides who may see a label; a redacted name is never listed here.
import { sql } from 'drizzle-orm';
import { boolean, text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vAuditLabels = radcore.view('v_audit_labels', {
  tableName: text(),
  id: uuid(),
  label: text(),
  // A document number, which the trail can be filtered by.
  numbered: boolean(),
}).as(sql`select 'invoices'::text as table_name, id, number as label, true as numbered from radcore.invoices
  union all
  select 'credit_notes'::text as table_name, id, number as label, true as numbered from radcore.credit_notes
  union all
  select 'deliveries'::text as table_name, id, number as label, true as numbered from radcore.deliveries
  union all
  select 'delivery_returns'::text as table_name, id, number as label, true as numbered from radcore.delivery_returns
  union all
  select 'sales_quotes'::text as table_name, id, number as label, true as numbered from radcore.sales_quotes
  union all
  select 'sales_orders'::text as table_name, id, number as label, true as numbered from radcore.sales_orders
  union all
  select 'vehicle_bookings'::text as table_name, id, number as label, true as numbered from radcore.vehicle_bookings
  union all
  select 'purchase_orders'::text as table_name, id, number as label, true as numbered from radcore.purchase_orders
  union all
  select 'goods_receipts'::text as table_name, id, number as label, true as numbered from radcore.goods_receipts
  union all
  select 'purchase_bills'::text as table_name, id, number as label, true as numbered from radcore.purchase_bills
  union all
  select 'supplier_returns'::text as table_name, id, number as label, true as numbered from radcore.supplier_returns
  union all
  select 'expenses'::text as table_name, id, number as label, true as numbered from radcore.expenses
  union all
  select 'payments'::text as table_name, id, number as label, true as numbered from radcore.payments
  union all
  select 'journal_entries'::text as table_name, id, number as label, true as numbered from radcore.journal_entries
  union all
  select 'jobs'::text as table_name, id, number as label, true as numbered from radcore.jobs
  union all
  select 'transfers'::text as table_name, id, number as label, true as numbered from radcore.transfers
  union all
  select 'stock_transfers'::text as table_name, id, number as label, true as numbered from radcore.stock_transfers
  union all
  select 'stock_counts'::text as table_name, id, number as label, true as numbered from radcore.stock_counts
  union all
  select 'stock_adjustments'::text as table_name, id, number as label, true as numbered from radcore.stock_adjustments
  union all
  select 'job_work_challans'::text as table_name, id, number as label, true as numbered from radcore.job_work_challans
  union all
  select 'job_work_receipts'::text as table_name, id, number as label, true as numbered from radcore.job_work_receipts
  union all
  select 'tds_deposits'::text as table_name, id, number as label, true as numbered from radcore.tds_deposits
  union all
  select 'gst_payments'::text as table_name, id, number as label, true as numbered from radcore.gst_payments
  union all
  select 'opening_balances'::text as table_name, id, number as label, true as numbered from radcore.opening_balances
  union all
  select 'supplier_credits'::text, id, note_number::text, true from radcore.supplier_credits
  union all
  select 'parties'::text, id, name::text, false from radcore.parties
  union all
  select 'items'::text, id, name::text, false from radcore.items
  union all
  select 'item_categories'::text, id, name::text, false from radcore.item_categories
  union all
  select 'units_of_measure'::text, id, code::text, false from radcore.units_of_measure
  union all
  select 'locations'::text, id, name::text, false from radcore.locations
  union all
  select 'accounts'::text, id, name::text, false from radcore.accounts
  union all
  select 'price_lists'::text, id, name::text, false from radcore.price_lists
  union all
  select 'expense_categories'::text, id, name::text, false from radcore.expense_categories
  union all
  select 'leads'::text, id, name::text, false from radcore.leads
  union all
  select 'lead_sources'::text, id, name::text, false from radcore.lead_sources
  union all
  select 'campaigns'::text, id, name::text, false from radcore.campaigns
  union all
  select 'employees'::text, id, name::text, false from radcore.employees
  union all
  select 'users'::text, id, display_name::text, false from radcore.users`);
