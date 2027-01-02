// Every permission key there is (RAD-36, ADR-001 §6a), with the module and words the permission matrix shows. A key
// not listed here can't be granted (`unknown_permission`). Each module's migration grants its own keys to the roles
// it names; its keys join this list with it. RAD-37's manifest test checks the list against the routes and the seed.

export type Permission = {
  readonly key: string;
  readonly module: string;
  readonly label: string;
  /** Only these roles may hold it, whatever the matrix says (D-20, D-109: only admin, owner and HR see pay). */
  readonly onlyRoles?: readonly string[];
  /** A role holding it needs the second sign-in factor, whatever its own setting (D-19, RAD-83): keys that move money
   * or reach payroll, HR or user administration. Each such module's keys join with it. */
  readonly secondFactor?: boolean;
  /** Granted at `all` scope only (RAD-90): a key a piiRecord names as `seenWith` unmasks by key, not scope, so an `own`
   * grant would show every record's personal fields. The database refuses an `own` grant of it. */
  readonly allOnly?: boolean;
  /** A piiRecord names it as `seenWith` (RAD-90, #182): holding it shows that record's personal fields, as pii:read
   * does, so the matrix warns of it. It's all-only too; the manifest test holds the two lists equal. */
  readonly unmasks?: boolean;
  /** The tables holding the records this key reaches, as `<db entry>#<table export>` ('@radcore/db/crm#leads'). Any
   * key may be granted at `own` scope, so a module service reading one of these applies the scope (E7, RAD-85). */
  readonly records?: readonly string[];
};

const tables = (db: string) => (...t: string[]) => t.map((x) => `@radcore/db/${db}#${x}`);
const sales = tables('sales');
const purchasing = tables('purchasing');
const STOCK_DOCS = ['@radcore/db/stock#stockTransfers', '@radcore/db/stock#stockCounts', '@radcore/db/stock#stockAdjustments'];
const JOB_WORK = ['@radcore/db/stock#jobWorkChallans', '@radcore/db/stock#jobWorkReceipts'];
const JOBS = ['@radcore/db/service#jobs'];
const LEADS = ['@radcore/db/crm#leads', '@radcore/db/crm#leadEnquiries', '@radcore/db/crm#leadActivities'];

/** In the order the matrix shows them: by module, then by key. */
export const PERMISSIONS: readonly Permission[] = Object.freeze([
  { key: 'session:read', module: 'My work', label: 'Their own account: profile, password and sessions' },
  { key: 'users:read', module: 'Admin', label: 'See people and their sessions' },
  { key: 'users:write', module: 'Admin', label: 'Invite people, change their role, deactivate them', secondFactor: true },
  { key: 'roles:read', module: 'Admin', label: 'See roles and what each may do' },
  { key: 'roles:write', module: 'Admin', label: 'Change what each role may do', secondFactor: true },
  { key: 'audit:read', module: 'Admin', label: 'Read the audit trail and security events' },
  { key: 'settings:read', module: 'Admin', label: 'See the business’s settings and its number-series prefixes' },
  { key: 'settings:write', module: 'Admin', label: 'Change the business’s settings and its number-series prefixes', secondFactor: true },
  // Outside services (ADR-013 §11, RAD-196): company-wide, so all-only. None moves money, so none takes the second factor.
  { key: 'integrations:read', module: 'Admin', label: 'See each outside service’s status, and its stuck and refused deliveries', allOnly: true },
  { key: 'integrations:retry', module: 'Admin', label: 'Send a stuck delivery’s work again', allOnly: true },
  { key: 'company:read', module: 'Company', label: 'See the company’s name, GSTIN and address' },
  { key: 'company:write', module: 'Company', label: 'Set the company’s name, GSTIN and address, which every invoice prints', secondFactor: true },
  { key: 'gst:read', module: 'GST', label: 'See GST rates by HSN and date' },
  { key: 'gst:write', module: 'GST', label: 'Add and correct GST rates, which every invoice uses', secondFactor: true },
  // ADR-010 §15 (RAD-154): the returns are the whole company's, so never by maker.
  { key: 'gst:returns', module: 'GST', label: 'Build and see GSTR-1 and GSTR-3B, and download the portal file', allOnly: true },
  // The filed-month lock (M5-08, ADR-009 §5, §9): company rows, so all-only. Undoing a filing needs a second person's
  // books:unlock (D-06).
  { key: 'gst:file', module: 'GST', label: 'Mark a month’s return filed, and ask to undo a filing', allOnly: true },
  { key: 'items:read', module: 'Items', label: 'See items, their categories and units' },
  { key: 'items:write', module: 'Items', label: 'Add and change items and their categories' },
  { key: 'parties:read', module: 'Parties', label: 'See customers, dealers, franchisees and suppliers' },
  { key: 'parties:write', module: 'Parties', label: 'Add and change parties' },
  { key: 'parties:contact', module: 'Parties', label: 'See customers’, dealers’ and franchisees’ contact details', allOnly: true, unmasks: true },
  { key: 'suppliers:contact', module: 'Parties', label: 'See suppliers’ contact details', allOnly: true, unmasks: true },
  { key: 'parties:manage', module: 'Parties', label: 'Set a party’s credit days and credit limit, and merge two records of one customer', secondFactor: true },
  { key: 'accounts:write', module: 'Journal', label: 'Change the chart of accounts: codes, and switching accounts off and on' },
  // The accounts a payment may name, for a screen's picker (RAD-116, the architect): no balance, so no second factor.
  { key: 'money_accounts:read', module: 'Payments', label: 'See the cash and bank accounts a payment may use', allOnly: true },
  // Receipts, payments and refunds as a list and one by one (RAD-116, for RAD-126): all-only, as receipts:print, since
  // payments isn't a scoped table. No balance on it, so not receivables:read, and no second factor: it moves nothing.
  { key: 'payments:read', module: 'Payments', label: 'See receipts, payments and refunds', allOnly: true },
  { key: 'payments:write', module: 'Payments', label: 'Record and cancel receipts, payments and refunds', secondFactor: true },
  // Expenses (M5-02, ADR-009 §9): owned by their maker; writing pays, so it takes the second factor.
  { key: 'expenses:read', module: 'Expenses', label: 'See expenses', records: ['@radcore/db/accounts#expenses'] },
  { key: 'expenses:write', module: 'Expenses', label: 'Enter, post and cancel expenses', records: ['@radcore/db/accounts#expenses'], secondFactor: true },
  // TDS sections and rates (M5-10, ADR-009 §9): company rows, so read all-only; writing changes every deduction, so it
  // takes the second factor, like gst:write.
  { key: 'tds:read', module: 'TDS', label: 'See TDS sections, rates and deductions', allOnly: true },
  { key: 'tds:write', module: 'TDS', label: 'Add and correct TDS rates, which every deduction uses', secondFactor: true },
  { key: 'payments:approve', module: 'Payments', label: 'Approve another person’s cash past the day’s limit', secondFactor: true, allOnly: true },
  // One posted receipt, printed by its id (the architect on RAD-120): no balance on it, so not receivables:read; all-only,
  // since payments isn't a scoped table.
  { key: 'receipts:print', module: 'Payments', label: 'Print customer receipts', allOnly: true },
  { key: 'receivables:read', module: 'Payments', label: 'See what each party owes: statements and the To collect list',
    records: ['@radcore/db/accounts#partyManagers'] },
  { key: 'receivables:remind', module: 'Payments', label: 'Record a reminder to a party of what they owe (needs seeing what they owe)',
    records: ['@radcore/db/accounts#partyManagers'] },
  { key: 'journal:read', module: 'Journal', label: 'See the chart of accounts and the journal' },
  { key: 'journal:post', module: 'Journal', label: 'Post a manual journal', secondFactor: true },
  { key: 'journal:approve', module: 'Journal', label: 'Approve a manual journal', secondFactor: true, allOnly: true },
  { key: 'journal:reverse', module: 'Journal', label: 'Reverse a journal entry', secondFactor: true },
  // The period lock and year close (M5-09, ADR-009 §6, §9): company rows, not owned records, so all-only. The lock moves
  // either way alone (D-104); reopening a year needs a second person's books:unlock (D-06). Both have the second factor.
  { key: 'books:lock', module: 'Journal', label: 'Lock and unlock a month, close a year, and ask to reopen a year',
    allOnly: true, secondFactor: true },
  { key: 'books:unlock', module: 'Journal', label: 'Approve reopening a closed year', allOnly: true,
    secondFactor: true },
  // Bank statements (M5-11, ADR-009 §9, §11): company rows, not owned records, so all-only. Importing needs
  // statement_files:write too, for the upload itself; reconciling posts bank charges (M5-13), so the second factor.
  { key: 'bank:read', module: 'Bank', label: 'See bank statement lines, matches and the reconciliation statement', allOnly: true },
  { key: 'bank:reconcile', module: 'Bank', label: 'Import bank statements, match and unmatch, and book bank charges', allOnly: true,
    secondFactor: true },
  // The accounts reports (M5-14, ADR-009 §9, §13): the whole company's figures, not owned records, so all-only.
  { key: 'reports:read', module: 'Reports', label: 'See the accounts reports: trial balance, profit and loss, balance sheet and the rest',
    allOnly: true },
  // Moving from Vyapar (M5-16, ADR-009 §9, §14): the import steps write the whole company's opening data, so all-only.
  { key: 'migration:write', module: 'Migration', label: 'Run the Vyapar import steps, and compare each day, give reasons and mark it reconciled', allOnly: true },
  { key: 'migration:approve', module: 'Migration', label: 'Approve the imported opening balances, which posts them, close the opening import and sign compared weeks', allOnly: true,
    secondFactor: true },
  { key: 'prices:read', module: 'Prices', label: 'See price lists and discount limits' },
  { key: 'prices:write', module: 'Prices', label: 'Draft price lists, which price nothing until approved' },
  { key: 'prices:approve', module: 'Prices', label: 'Approve another person’s price list, and set discount limits', secondFactor: true, allOnly: true },
  { key: 'sales:read', module: 'Sales', label: 'See quotes, orders, deliveries, delivery returns, invoices and credit notes',
    records: sales('salesQuotes', 'salesOrders', 'deliveries', 'deliveryReturns', 'invoices', 'creditNotes') },
  // Apart from sales:read (RAD-278, D-112): the counter reads its invoices without the company's sales by month.
  { key: 'sales:dashboard', module: 'Sales', label: 'See the sales dashboard: sales by month' },
  { key: 'sales:write', module: 'Sales', label: 'Draft and send quotes, and draft, confirm and close orders',
    records: sales('salesQuotes', 'salesOrders') },
  { key: 'agents:read', module: 'Sales', label: 'See agents and their commission rates' },
  { key: 'agents:write', module: 'Sales', label: 'Add agents and set their rates' },
  { key: 'deliveries:write', module: 'Sales', label: 'Draft and post deliveries, and take delivered goods back before invoicing',
    records: sales('deliveries', 'deliveryReturns') },
  // Cancelling a posted delivery or return mirrors its stock and books (RAD-114, the architect's ruling): its own key.
  { key: 'deliveries:cancel', module: 'Sales', label: 'Cancel a posted delivery or delivery return',
    records: sales('deliveries', 'deliveryReturns') },
  { key: 'invoices:write', module: 'Sales', label: 'Draft and post invoices of delivered goods', records: sales('invoices') },
  // Its own key, so cancelling can be kept from the counter (the architect on RAD-113), without the second factor
  // (Sarthak, 20 Nov). Its route is RAD-114's.
  { key: 'invoices:cancel', module: 'Sales', label: 'Cancel a posted invoice', records: sales('invoices') },
  // A link shows the invoice outside the app to whoever holds it, so sharing is its own key (the architect on RAD-118),
  // without the second factor: it moves no money.
  { key: 'invoices:share', module: 'Sales', label: 'Send a customer a link to a posted invoice, and revoke one',
    records: sales('invoices') },
  // Credit notes (RAD-114, the architect's ruling): drafted at the counter too; every one approved by someone else, with
  // the second factor since it moves money (Sarthak, 20 Nov); cancelling is its own key.
  { key: 'credit_notes:write', module: 'Sales', label: 'Draft credit notes and send them for approval', records: sales('creditNotes') },
  { key: 'credit_notes:approve', module: 'Sales', label: 'Approve another person’s credit note, which posts it and pays its refund',
    secondFactor: true, records: sales('creditNotes') },
  { key: 'credit_notes:cancel', module: 'Sales', label: 'Cancel a posted credit note', records: sales('creditNotes') },
  { key: 'sales:override', module: 'Sales', label: 'Approve another person’s sale over a credit limit, below cost or over a discount limit',
    secondFactor: true },
  // Who may ask; sales:override approves (RAD-115, Sarthak's "Allow with approval"). No second factor: the approval has it.
  { key: 'sales:counter_credit', module: 'Sales', label: 'Ask to leave a balance on a counter sale', allOnly: true },
  { key: 'invoices:extend_due', module: 'Sales', label: 'Set a due date past the customer’s credit days', allOnly: true },
  // Purchasing (ADR-008 §13, RAD-136): ordinary catalogue keys, scoped by each document's maker, with no second factor,
  // since none moves money (D-19). Approving is someone else's, under its own key.
  { key: 'purchasing:read', module: 'Purchasing', label: 'See purchase orders, goods receipts, bills and supplier returns',
    records: purchasing('purchaseOrders', 'goodsReceipts', 'purchaseBills', 'supplierReturns', 'importShipments') },
  { key: 'purchasing:write', module: 'Purchasing', label: 'Draft, place, change, close short and cancel purchase orders',
    records: purchasing('purchaseOrders') },
  { key: 'purchasing:approve', module: 'Purchasing', label: 'Approve a purchase order above its placer’s limit, and set the limits' },
  // Goods coming in (ADR-008 §6, §13, RAD-137): `inward`, since `receipts` are payments. Recording what arrived is one key;
  // inspecting it, posting it and undoing it is another, which also re-inspects rejects (§9).
  { key: 'inward:write', module: 'Purchasing', label: 'Record goods that arrived against a purchase order', records: purchasing('goodsReceipts') },
  { key: 'inward:qc', module: 'Purchasing', label: 'Inspect and post goods receipts, cancel them, and re-inspect rejects',
    records: purchasing('goodsReceipts') },
  // Supplier bills (M4-03, RAD-138; ADR-008 §13): none needs the second factor, since a bill makes a payable and paying it
  // is M3-12's (D-19). Records by who entered each (created_by).
  { key: 'bills:write', module: 'Purchasing', label: 'Enter, post and cancel supplier bills', records: purchasing('purchaseBills', 'importShipments') },
  { key: 'bills:approve', module: 'Purchasing', label: 'Approve a supplier bill over the tolerance' },
  // Integrations (ADR-013 §11, RAD-197): all-only, no second factor, since none moves money by itself. A released online order
  // still passes the order's own checks.
  { key: 'integrations:manage', module: 'Integrations', label: 'Map the online store’s items to ours', allOnly: true },
  { key: 'online_orders:review', module: 'Integrations', label: 'Release or reject online orders held for review', allOnly: true },
  // Rejects back to their supplier (ADR-008 §8, §13, RAD-140): the stores send them, accounts raise the debit notes.
  { key: 'supplier_returns:write', module: 'Purchasing', label: 'Return rejects to their supplier, raise debit notes, and undo a return',
    records: purchasing('supplierReturns') },
  // Vehicle bookings (M3-13, RAD-117; ADR-007 §5): a booking holds a unit and takes its advance. Scoped by who made it.
  // Refunding a cancelled booking's advance is keyed by how much of what's left (Sarthak, 20 Nov): all of it needs
  // refund_full, a part refund_part; each moves money out, so each needs the second factor (D-19).
  { key: 'bookings:read', module: 'Bookings', label: 'See vehicle bookings and test rides',
    records: sales('vehicleBookings', 'testRides') },
  { key: 'bookings:write', module: 'Bookings', label: 'Book a vehicle and take its advance, cancel a booking, and schedule test rides',
    records: sales('vehicleBookings', 'testRides') },
  { key: 'bookings:refund_full', module: 'Bookings', label: 'Refund all of what’s left of a cancelled booking’s advance', secondFactor: true },
  { key: 'bookings:refund_part', module: 'Bookings', label: 'Refund part of what’s left of a cancelled booking’s advance', secondFactor: true },
  { key: 'pii:read', module: 'Personal data', label: 'See personal details unmasked' },
  { key: 'pay:read', module: 'Personal data', label: 'See salaries and bank details', onlyRoles: ['admin', 'owner', 'hr'], secondFactor: true },
  { key: 'pay:write', module: 'Personal data', label: 'Propose salary and bank changes, and prepare a payroll month', onlyRoles: ['admin', 'owner', 'hr'], secondFactor: true },
  { key: 'payroll:approve', module: 'Personal data', label: 'Approve salary and bank changes, and approve or reopen a payroll month', onlyRoles: ['admin', 'owner'], secondFactor: true, allOnly: true },
  { key: 'payroll:setup', module: 'Personal data', label: 'Change and confirm the PF, ESIC, professional tax and LWF rates', onlyRoles: ['admin'], secondFactor: true },
  { key: 'payroll:pay', module: 'Personal data', label: 'Record payroll payments and give advances', onlyRoles: ['admin', 'accounts'], secondFactor: true },
  { key: 'photo_files:read', module: 'Files', label: 'See job photos' },
  { key: 'photo_files:write', module: 'Files', label: 'Upload job photos' },
  { key: 'resume_files:read', module: 'Files', label: 'See applicants’ résumés', secondFactor: true },
  { key: 'resume_files:write', module: 'Files', label: 'Upload applicants’ résumés', secondFactor: true },
  { key: 'statement_files:read', module: 'Files', label: 'See bank statements', secondFactor: true },
  { key: 'statement_files:write', module: 'Files', label: 'Upload bank statements', secondFactor: true },
  { key: 'import_files:read', module: 'Files', label: 'See import files' },
  { key: 'import_files:write', module: 'Files', label: 'Upload import files' },
  // Stock (M2-14, RAD-92): the places stock can be. A location has no owner, so its keys name no records. The stock
  // documents (M4-06, ADR-008 §13) are their makers' (created_by), so stock:read and the keys that move them name them.
  { key: 'locations:read', module: 'Stock', label: 'See locations' },
  { key: 'stock:read', module: 'Stock', label: 'See stock on hand, by place, batch and serial, and stock transfers, counts, adjustments and job work',
    records: [...STOCK_DOCS, ...JOB_WORK] },
  { key: 'stock:move', module: 'Stock', label: 'Transfer stock between places, and undo a transfer', records: STOCK_DOCS },
  { key: 'job_work:write', module: 'Stock', label: 'Send goods for job work and receive them back, and undo either', records: JOB_WORK },
  { key: 'stock:count', module: 'Stock', label: 'Count stock and propose adjustments', records: STOCK_DOCS },
  { key: 'stock:approve', module: 'Stock', label: 'Approve stock counts and adjustments, and cancel them',
    records: STOCK_DOCS },
  { key: 'locations:write', module: 'Stock', label: 'Add and change locations, switch them off' },
  // HR (M2-14, RAD-92): the employee master. Writing it reaches HR, so it needs the second factor (D-19); reading is a
  // directory whose contact details stay masked without pii:read. Any role may be granted either (Sarthak, 15 Nov).
  { key: 'employees:read', module: 'HR', label: 'See the employee list' },
  { key: 'employees:write', module: 'HR', label: 'Add and change employees, switch them off', secondFactor: true },
  // Attendance (RAD-214, ADR-014 §4, §11): the register, HR's marks and corrections, and the holidays.
  { key: 'attendance:read', module: 'HR', label: 'See everyone’s attendance', allOnly: true },
  { key: 'attendance:write', module: 'HR', label: 'Mark and correct anyone’s attendance', secondFactor: true, allOnly: true },
  { key: 'leave:approve', module: 'HR', label: 'Approve or refuse anyone’s leave', secondFactor: true, allOnly: true },
  { key: 'hr:setup', module: 'HR', label: 'Set the holidays and leave types' },
  // Cost prices (RC-164): a field marked cost() is masked whole without it, on screens and in exports. Any role may be
  // granted it; admin, owner, accounts and stores start with it (the architect on RAD-92; Sarthak, 15 Nov).
  { key: 'cost:read', module: 'Costs', label: 'See cost prices' },
  // The masters workbook (M2-14, RAD-92): one file of every master the person may read, a sheet each. Any role may be
  // granted it; admin and owner start with it.
  { key: 'masters:export', module: 'Masters', label: 'Export the masters workbook' },
  // Leads (M3-02, RAD-106): granted at `own`, a person sees and captures into their own leads only (E7). A lead's phone
  // and email show with pii:read or leads:contact, which reaches only the leads leads:read lets them open (the architect).
  { key: 'leads:read', module: 'Leads', label: 'See leads and their enquiries', records: LEADS },
  { key: 'leads:write', module: 'Leads', label: 'Add and work leads', records: LEADS },
  { key: 'leads:contact', module: 'Leads', label: 'See the phone and email of the leads they may open', allOnly: true, unmasks: true },
  // D-11 (Sarthak, 20 Nov; the architect on RAD-109): with leads:read and leads:write at `own`, also the leads no one
  // owns, and acting on one takes it. A scope on it means nothing, so it's all-only.
  { key: 'leads:unassigned', module: 'Leads', label: 'See and take unassigned leads', allOnly: true },
  // The CRM's own lists (the architect on RAD-109): kept up by marketing as they work, so no second factor.
  { key: 'leads:setup', module: 'Leads', label: 'Set up lead sources, lost reasons, follow-up plans and quick replies' },
  // Campaigns and ad spend (M3-06, RAD-110; the architect): apart from leads:setup, since ad spend is money, so cost per
  // lead can be seen without editing spend. Campaigns are no one's records, so both are all-only; no second factor.
  { key: 'campaigns:read', module: 'Leads', label: 'See campaigns, ad spend and cost per lead', allOnly: true },
  { key: 'campaigns:write', module: 'Leads', label: 'Make and end campaigns, and record ad spend', allOnly: true },
  // The workshop's setup (ADR-011 §5, RAD-190).
  { key: 'jobs:setup', module: 'Workshop', label: 'Set up product types, models, spare parts and checklists' },
  // The workshop (ADR-011 §5, RAD-180). A technician holds jobs:read and jobs:work at `own`: the jobs assigned to them.
  { key: 'jobs:read', module: 'Workshop', label: 'See job cards, the job queue and a job’s history', records: JOBS },
  { key: 'jobs:intake', module: 'Workshop', label: 'Take in a device, receive or discard a counter form, and correct intake details' },
  { key: 'jobs:assign', module: 'Workshop', label: 'Reassign a job, and set which product types each technician takes' },
  { key: 'jobs:work', module: 'Workshop', label: 'Do the checklist and diagnosis, pick and fit parts, and finish the repair', records: JOBS },
  { key: 'estimates:read', module: 'Workshop', label: 'See prices on jobs and estimates' },
  { key: 'estimates:write', module: 'Workshop', label: 'Price, send and revise estimates, and record the customer’s answer' },
  { key: 'jobs:warranty', module: 'Workshop', label: 'Set a job’s warranty against the one worked out from the sale date' },
  { key: 'jobs:share', module: 'Workshop', label: 'Make a job’s tracking link and send it on WhatsApp' },
  { key: 'jobs:hand_back', module: 'Workshop', label: 'Hand a device back, with or without a bill' },
  { key: 'jobs:cancel', module: 'Workshop', label: 'Cancel and reopen jobs' },
  { key: 'jobs:reports', module: 'Workshop', label: 'See the workshop’s money and the technicians’ figures on its dashboard, and export the job register', allOnly: true },
  { key: 'warranty_claims:write', module: 'Workshop', label: 'Claim a fitted part from its supplier, and book the supplier’s credit', allOnly: true },
  // D-054 (RAD-278): the rider a franchise sold to, whose name and phone it shows.
  { key: 'units:register', module: 'Workshop', label: 'Record who rode a franchise’s vehicle away, and see their name and phone', allOnly: true, unmasks: true },
  // Tasks (M6-O1/O2, RAD-192/193; the architect, 5 Dec): every role at `own`, its own tasks; admin, owner and operations
  // at `all`. tasks:allocate (all-only) hands any task to anyone, sees the unallocated ones and keeps the projects.
  { key: 'tasks:read', module: 'Tasks', label: 'See tasks', records: ['@radcore/db/ops#tasks'] },
  { key: 'tasks:write', module: 'Tasks', label: 'Add tasks and move them on the board', records: ['@radcore/db/ops#tasks'] },
  { key: 'tasks:allocate', module: 'Tasks', label: 'Allocate any task, see unallocated tasks and keep projects', allOnly: true },
  { key: 'routines:setup', module: 'Tasks', label: 'Set up routines: the tasks that repeat daily, weekly or monthly' },
  { key: 'assets:setup', module: 'Tasks', label: 'Keep the asset register and set maintenance plans on it' },
].map((p) => Object.freeze(p)));

/**
 * The signed-in basics: every role keeps these, so nobody loses their own account, password and sessions to a
 * matrix edit. Every key comes only from a role's grants (RAD-35), so the matrix refuses to drop one. `session:write`
 * and My work's other keys join this list as they're declared.
 */
export const SIGNED_IN_BASICS: readonly string[] = Object.freeze(['session:read']);

/** The keys whose holder needs the second sign-in factor (D-19, RAD-83). */
export const SECOND_FACTOR_KEYS: readonly string[] = Object.freeze(PERMISSIONS.filter((p) => p.secondFactor).map((p) => p.key));

/** Every table some key's records live in: a module service reads one only with the record scope applied (E7). */
export const SCOPED_TABLES: readonly string[] = Object.freeze([...new Set(PERMISSIONS.flatMap((p) => p.records ?? []))].toSorted());
