// The audit trail's words for database names (RAD-277). Only the ones people see often, or that read badly by
// themselves, are written here; the rest are the name made readable (admin/audit/words.ts).
export const AUDIT_TABLES: Readonly<Record<string, string>> = {
  // Sales
  parties: 'Party', party_managers: 'Party’s account manager', party_price_lists: 'Party’s price list', price_lists: 'Price list',
  price_list_rates: 'Price list rate', price_list_versions: 'Price list version', discount_limits: 'Discount limit',
  sales_quotes: 'Quotation', sales_quote_lines: 'Quotation line', sales_quote_texts: 'Quotation note', sales_orders: 'Sales order',
  sales_order_lines: 'Sales order line', sales_order_texts: 'Sales order note', deliveries: 'Delivery', delivery_lines: 'Delivery line',
  delivery_couriers: 'Delivery’s courier', delivery_returns: 'Delivery return', delivery_return_lines: 'Delivery return line',
  agents: 'Agent', commission_bill_lines: 'Commission on a bill', commissions: 'Commission', invoices: 'Invoice', invoice_lines: 'Invoice line', invoice_texts: 'Invoice note', invoice_emails: 'Invoice email',
  invoice_amendments: 'Invoice amendment', credit_notes: 'Credit note', credit_note_lines: 'Credit note line',
  vehicle_bookings: 'Vehicle booking', test_rides: 'Test ride', leads: 'Lead', lead_activities: 'Lead activity',
  // Purchases
  purchase_orders: 'Purchase order', purchase_order_lines: 'Purchase order line', purchase_order_texts: 'Purchase order note',
  purchase_order_limits: 'Purchase order limit', goods_receipts: 'Goods receipt', goods_receipt_lines: 'Goods receipt line',
  purchase_bills: 'Purchase bill', purchase_bill_lines: 'Purchase bill line', purchase_bill_texts: 'Purchase bill note',
  import_shipments: 'Import shipment', import_shipment_receipts: 'Shipment’s goods receipt', import_shipment_costs: 'Shipment cost',
  supplier_returns: 'Supplier return', supplier_return_lines: 'Supplier return line', supplier_return_debits: 'Debit note line',
  supplier_credits: 'Supplier credit', supplier_credit_lines: 'Supplier credit line', expenses: 'Expense', expense_lines: 'Expense line',
  expense_categories: 'Expense category', expense_category_accounts: 'Expense category’s account',
  // Payments and books
  payments: 'Payment', payment_allocations: 'Payment applied', credit_applications: 'Credit applied', payment_reminders: 'Payment reminder',
  payment_tds: 'Payment’s TDS', accounts: 'Account', bank_accounts: 'Bank account', bank_statement_lines: 'Bank statement line',
  bank_matches: 'Bank match', journal_entries: 'Journal entry', journal_lines: 'Journal line', period_lock: 'Period lock',
  month_locks: 'Month lock', gst_rates: 'GST rate', gst_filings: 'GST filing', gst_payments: 'GST payment',
  gst_adjustments: 'GST adjustment', rcm_rules: 'Reverse charge rule', tds_sections: 'TDS section', tds_rates: 'TDS rate',
  tds_deductions: 'TDS deduction', tds_deposits: 'TDS deposit',
  // Stock
  items: 'Item', item_categories: 'Item category', item_pictures: 'Item picture', locations: 'Location', batches: 'Batch', units: 'Unit',
  units_of_measure: 'Unit of measure', unit_events: 'Unit history entry', stock_movements: 'Stock movement',
  stock_transfers: 'Stock transfer', stock_transfer_lines: 'Stock transfer line', stock_counts: 'Stock count',
  stock_count_lines: 'Stock count line', stock_adjustments: 'Stock adjustment', stock_adjustment_lines: 'Stock adjustment line',
  // Jobs
  jobs: 'Job', job_parts: 'Job part', job_checks: 'Job check', job_diagnoses: 'Job diagnosis', job_events: 'Job history entry',
  job_photos: 'Job photo', job_signatures: 'Job signature', estimates: 'Estimate', estimate_lines: 'Estimate line',
  warranty_claims: 'Warranty claim', unit_riders: 'Vehicle rider', warranty_claim_lines: 'Warranty claim line', job_work_challans: 'Job work challan',
  job_work_receipts: 'Job work receipt',
  // People
  users: 'User', employees: 'Employee', applicants: 'Applicant', attendance_days: 'Attendance day', leave_requests: 'Leave request',
  employee_weekly_offs: 'Own weekly off', employee_leave_days: 'Own leave days',
  payroll_months: 'Payroll month', payslips: 'Payslip', salary_advances: 'Salary advance', salary_history: 'Salary change',
  technicians: 'Technician', tasks: 'Task', approvals: 'Approval', sessions: 'Sign-in session',
  // Settings
  settings: 'Setting', company: 'Company details', roles: 'Role', role_grants: 'Role permission', role_templates: 'Role template',
  secrets: 'Secret', files: 'File', exports: 'Export', number_counters: 'Numbering', series_prefixes: 'Number series prefix',
  channel_order_events: 'Online order event', jobs_outbox: 'Queued task', saved_once: 'Saved request', bootstrap: 'First set-up',
};

export const AUDIT_COLUMNS: Readonly<Record<string, string>> = {
  id: 'ID', source_id: 'Lead source', party_id: 'Party', user_id: 'User', active: 'Active', hsn: 'HSN code', sac: 'SAC code', qty: 'Quantity',
  line_no: 'Line', fy_start: 'Financial year', supplier_invoice_number: 'Supplier’s invoice number',
  supplier_invoice_date: 'Supplier’s invoice date', supplier_gstin: 'Supplier’s GSTIN', tds: 'TDS', owed: 'Owed after TDS',
  gst_rate: 'GST rate', cgst: 'CGST', sgst: 'SGST', igst: 'IGST', second_factor_required: 'Second sign-in step required',
  address_line1: 'Address', address_line2: 'Address line 2', ship_address_line1: 'Shipping address',
  ship_address_line2: 'Shipping address line 2', ship_state_code: 'Shipping state', ship_pincode: 'Shipping PIN code',
  state_code: 'State', pincode: 'PIN code',
};
