// The main menu (RC-151): each entry lists the pages it can lead to and the permission each one needs. A person sees
// an entry only when they may open at least one of its pages, and it takes them to the first such page, so nobody is
// sent to a screen they can't use. The server still checks every request; this only hides.
// Each module's screens add their entries here as they land.
import type { PermissionKey } from '@radcore/lib-common';
import type { MessageKey } from '../../lib/i18n/index.ts';

/** `also`: a second key the page needs, when it reads two kinds of record (the bank page: its lines and the money accounts). */
export type NavPage = { href: string; label: MessageKey; perm: PermissionKey | null; also?: PermissionKey };
/** `section`: a path prefix whose pages all count as this entry (the admin area's pages), unless another entry lists a
 * longer match (Masters within /admin). */
export type NavItem = { label: MessageKey; pages: readonly NavPage[]; section?: string };
/** An entry as one person sees it: where it takes them. */
export type MenuEntry = { href: string; label: MessageKey; section?: string };

/** The admin area's pages, in the order Admin tries them (RAD-57; keys as RAD-35 grants them): people, access and the
 * company's settings. The masters have their own entry since RAD-176. */
export const ADMIN_PAGES = [
  { href: '/admin/users', label: 'admin.nav.users', perm: 'users:read' },
  { href: '/admin/roles', label: 'admin.nav.roles', perm: 'roles:read' },
  { href: '/admin/permissions', label: 'admin.nav.permissions', perm: 'roles:read' },
  { href: '/admin/sessions', label: 'admin.nav.sessions', perm: 'users:read' },
  { href: '/admin/audit', label: 'admin.nav.audit', perm: 'audit:read' },
  { href: '/admin/company', label: 'admin.nav.company', perm: 'company:read' },
  { href: '/admin/settings', label: 'admin.nav.settings', perm: 'settings:read' },
  { href: '/admin/number-series', label: 'admin.nav.series', perm: 'settings:read' },
  { href: '/admin/integrations', label: 'admin.nav.integrations', perm: 'integrations:read' },
  { href: '/admin/whatsapp', label: 'whatsapp.nav', perm: 'integrations:manage' },
] as const satisfies readonly NavPage[];

/** The masters (RAD-176): the lists every document draws on, split out of Admin. Parties and items first, as they're
 * opened most; the pages keep their /admin addresses, and the menu marks Masters on them (areaOf). */
export const MASTERS_PAGES = [
  { href: '/admin/parties', label: 'admin.nav.parties', perm: 'parties:read' },
  { href: '/admin/items', label: 'admin.nav.items', perm: 'items:read' },
  { href: '/admin/locations', label: 'admin.nav.locations', perm: 'locations:read' },
  { href: '/admin/price-lists', label: 'admin.nav.prices', perm: 'prices:read' },
  { href: '/admin/price-approvals', label: 'admin.nav.priceApprovals', perm: 'prices:approve' },
  { href: '/admin/discount-limits', label: 'admin.nav.discounts', perm: 'prices:read' },
  { href: '/admin/po-limits', label: 'purchases.nav.limits', perm: 'purchasing:read' },
  { href: '/admin/gst-rates', label: 'admin.nav.gst', perm: 'gst:read' },
  { href: '/admin/rcm-rules', label: 'gst.nav.rcm', perm: 'gst:read' },
  { href: '/admin/workshop', label: 'workshop.nav.setup', perm: 'jobs:setup', also: 'items:read' },
  { href: '/admin/workshop/parts', label: 'workshop.nav.parts', perm: 'jobs:setup', also: 'items:read' },
] as const satisfies readonly NavPage[];

/** The GST returns and payments (RAD-176), split out of Accounts; the pages keep their /accounts/gst addresses. */
export const GST_PAGES = [
  { href: '/accounts/gst/gstr1', label: 'gst.nav.gstr1', perm: 'gst:returns' },
  { href: '/accounts/gst/gstr3b', label: 'gst.nav.gstr3b', perm: 'gst:returns' },
  { href: '/accounts/gst/filings', label: 'gst.fil.nav', perm: 'gst:returns' },
  { href: '/accounts/gst/filings/approvals', label: 'gst.fil.navApprovals', perm: 'books:unlock' },
  { href: '/accounts/gst/payments', label: 'gst.pay.nav', perm: 'payments:read' },
] as const satisfies readonly NavPage[];

/** The accounts area's pages (RAD-100): the journal first, as accounts staff read it most. */
export const ACCOUNTS_PAGES = [
  { href: '/accounts/journal', label: 'books.nav.journal', perm: 'journal:read' },
  { href: '/accounts/chart', label: 'books.nav.chart', perm: 'journal:read' },
  { href: '/accounts/reports/trial-balance', label: 'reports.nav.trial', perm: 'reports:read' },
  { href: '/accounts/reports/profit-and-loss', label: 'reports.nav.pl', perm: 'reports:read' },
  { href: '/accounts/reports/balance-sheet', label: 'reports.nav.bs', perm: 'reports:read' },
  { href: '/accounts/reports/cash-book', label: 'reports.nav.cash', perm: 'reports:read', also: 'money_accounts:read' },
  { href: '/accounts/reports/stock-valuation', label: 'reports.nav.valuation', perm: 'reports:read' },
  { href: '/accounts/reports/profit', label: 'reports.nav.profit', perm: 'reports:read' },
  { href: '/accounts/reports/hsn-summary', label: 'reports.nav.hsn', perm: 'reports:read' },
  { href: '/accounts/reports/ledger', label: 'reports.nav.ledger', perm: 'reports:read', also: 'journal:read' },
  { href: '/accounts/reports/party-ledger', label: 'reports.nav.party', perm: 'reports:read', also: 'parties:read' },
  { href: '/accounts/reports/day-book', label: 'reports.nav.day', perm: 'reports:read' },
  { href: '/accounts/reports/ageing', label: 'reports.nav.ageing', perm: 'reports:read' },
  { href: '/accounts/collect', label: 'books.nav.collect', perm: 'receivables:read' },
  { href: '/accounts/payments', label: 'books.nav.pay', perm: 'payments:read' },
  { href: '/accounts/bank', label: 'books.nav.bank', perm: 'bank:read', also: 'money_accounts:read' },
  { href: '/accounts/bank/reconciliation', label: 'books.nav.reconciliation', perm: 'bank:read', also: 'money_accounts:read' },
  { href: '/accounts/transfers', label: 'books.nav.transfers', perm: 'payments:read' },
  { href: '/accounts/expenses', label: 'books.nav.expenses', perm: 'expenses:read' },
  { href: '/accounts/expenses/approvals', label: 'books.nav.expenseApprovals', perm: 'payments:approve', also: 'expenses:read' },
  { href: '/accounts/tds', label: 'books.nav.tdsDeposits', perm: 'tds:read' },
  { href: '/accounts/tds/rates', label: 'books.nav.tdsRates', perm: 'tds:read' },
  { href: '/accounts/period', label: 'books.nav.period', perm: 'books:lock' },
  { href: '/accounts/period/approvals', label: 'books.nav.unlocks', perm: 'books:unlock' },
  { href: '/accounts/expense-categories', label: 'books.nav.expenseCategories', perm: 'journal:read', also: 'expenses:read' },
  { href: '/accounts/vyapar', label: 'books.nav.vyapar', perm: 'migration:write', also: 'import_files:write' },
  { href: '/accounts/vyapar/opening', label: 'books.nav.opening', perm: 'reports:read' },
] as const satisfies readonly NavPage[];

/** The sales area's pages (RAD-125): quotes first, as an order usually starts from one. */
export const SALES_PAGES = [
  { href: '/sales/quotes', label: 'sales.nav.quotes', perm: 'sales:read' },
  { href: '/sales/orders', label: 'sales.nav.orders', perm: 'sales:read' },
  { href: '/sales/deliveries', label: 'sales.nav.deliveries', perm: 'sales:read' },
  { href: '/sales/delivery-returns', label: 'sales.nav.returns', perm: 'sales:read' },
  { href: '/sales/invoices', label: 'sales.nav.invoices', perm: 'sales:read' },
  { href: '/sales/credit-notes', label: 'sales.nav.credits', perm: 'sales:read' },
  { href: '/sales/quick-bill', label: 'sales.nav.quick', perm: 'invoices:write' },
  { href: '/sales/test-rides', label: 'sales.nav.rides', perm: 'bookings:read' },
  { href: '/sales/bookings', label: 'sales.nav.bookings', perm: 'bookings:read' },
  // Whoever may decide an override, or a credit note: one page, offered under either key (the section menu lists it once).
  { href: '/sales/online-orders', label: 'sales.nav.online', perm: 'online_orders:review' },
  { href: '/sales/approvals', label: 'sales.nav.approvals', perm: 'sales:override' },
  { href: '/sales/approvals', label: 'sales.nav.approvals', perm: 'credit_notes:approve' },
] as const satisfies readonly NavPage[];

/** The CRM area's pages (RAD-122): leads first, as the sales team works them most. */
const CRM_PAGES = [
  { href: '/crm/leads', label: 'crm.nav.leads', perm: 'leads:read' },
  { href: '/crm/board', label: 'crm.nav.board', perm: 'leads:read' },
  { href: '/crm/lists', label: 'crm.nav.lists', perm: 'leads:setup' },
  { href: '/crm/sources', label: 'crm.nav.sources', perm: 'leads:setup' },
  { href: '/crm/set-aside', label: 'crm.nav.setAside', perm: 'leads:setup' },
  { href: '/crm/campaigns', label: 'crm.nav.campaigns', perm: 'campaigns:read' },
  { href: '/crm/ad-spend', label: 'crm.nav.adSpend', perm: 'campaigns:read' },
] as const satisfies readonly NavPage[];

/** The purchasing area's pages (RAD-143): purchase orders first, then the goods receipts (RAD-143); the approval queue for those who decide. */
/** The workshop's desk (RAD-180, ADR-011): taking a device in, and the jobs. */
const WORKSHOP_DESK_PAGES = [
  { href: '/workshop/intake', label: 'jobs.nav.intake', perm: 'jobs:intake' },
  { href: '/workshop/counter', label: 'counter.nav', perm: 'jobs:intake' },
  { href: '/workshop/jobs', label: 'jobs.nav.queue', perm: 'jobs:read' },
  { href: '/workshop/dashboard', label: 'jobs.nav.dashboard', perm: 'jobs:read' },
  { href: '/workshop/register', label: 'jobs.nav.register', perm: 'jobs:read' },
  { href: '/workshop/claims', label: 'claims.nav', perm: 'warranty_claims:write' },
] as const satisfies readonly NavPage[];

export const PURCHASES_PAGES = [
  { href: '/purchases/orders', label: 'purchases.nav.orders', perm: 'purchasing:read' },
  { href: '/purchases/receipts', label: 'inward.nav.receipts', perm: 'purchasing:read' },
  { href: '/purchases/bills', label: 'purchases.nav.bills', perm: 'purchasing:read' },
  { href: '/purchases/returns', label: 'purchases.nav.returns', perm: 'purchasing:read' },
  { href: '/purchases/approvals', label: 'purchases.nav.approvals', perm: 'purchasing:approve' },
  { href: '/purchases/bills/approvals', label: 'purchases.nav.billApprovals', perm: 'bills:approve' },
] as const satisfies readonly NavPage[];

/** The stock area's pages (RAD-144): counts first, as stores work them most; the queue for those who approve. */
const STOCK_PAGES = [
  { href: '/stock/on-hand', label: 'stock.nav.onHand', perm: 'stock:read' },
  { href: '/stock/units', label: 'stock.nav.units', perm: 'stock:read' },
  { href: '/stock/counts', label: 'stock.nav.counts', perm: 'stock:read' },
  { href: '/stock/adjustments', label: 'stock.nav.adjustments', perm: 'stock:read' },
  { href: '/stock/transfers', label: 'stock.nav.transfers', perm: 'stock:read' },
  { href: '/stock/job-work', label: 'stock.nav.jobWork', perm: 'stock:read' },
  { href: '/stock/online-items', label: 'stock.nav.online', perm: 'integrations:manage', also: 'items:read' },
  { href: '/stock/approvals', label: 'stock.nav.approvals', perm: 'stock:approve' },
] as const satisfies readonly NavPage[];

/** The workshop's pages (RAD-182): a technician's own jobs, and the service head's technicians. */
const WORKSHOP_PAGES = [
  { href: '/service/my-jobs', label: 'tech.nav.jobs', perm: 'jobs:read' },
  { href: '/service/technicians', label: 'tech.nav.technicians', perm: 'jobs:assign' },
] as const satisfies readonly NavPage[];

/** People (RAD-212, ADR-014): the employees, then hiring. */
const HR_PAGES = [
  { href: '/hr/employees', label: 'hr.nav.employees', perm: 'employees:read' },
  { href: '/hr/hiring', label: 'hr.nav.hiring', perm: 'employees:read' },
  { href: '/hr/attendance', label: 'hr.nav.attendance', perm: 'attendance:read' },
  { href: '/hr/leave', label: 'hr.nav.leave', perm: 'leave:approve' },
  { href: '/hr/leave-types', label: 'hr.nav.leaveTypes', perm: 'hr:setup' },
  { href: '/hr/holidays', label: 'hr.nav.holidays', perm: 'hr:setup' },
  { href: '/hr/pay-approvals', label: 'hr.nav.payApprovals', perm: 'pay:write' },
  { href: '/hr/payroll', label: 'hr.nav.payroll', perm: 'pay:write' },
  { href: '/hr/payroll-payments', label: 'hr.nav.payrollPayments', perm: 'payroll:pay' },
  { href: '/hr/statutory', label: 'hr.nav.statutory', perm: 'payroll:setup' },
] as const satisfies readonly NavPage[];

export const NAV: readonly NavItem[] = [
  { label: 'nav.home', pages: [{ href: '/', label: 'nav.home', perm: null }] },
  // The dashboard (RAD-176): offered to whoever reads any of its figures; each card checks its own key.
  { label: 'nav.dashboard', pages: [{ href: '/dashboard', label: 'nav.dashboard', perm: 'reports:read' }, { href: '/dashboard', label: 'nav.dashboard', perm: 'gst:returns' }] },
  // The owner holds audit:read alone (RAD-35), so Admin opens on the audit trail for them.
  { label: 'nav.sales', pages: SALES_PAGES, section: '/sales' },
  // One Workshop entry: the desk's pages (RAD-180) and the technicians' (RAD-182), each listed so each counts as it.
  { label: 'nav.workshop', pages: [...WORKSHOP_DESK_PAGES, ...WORKSHOP_PAGES], section: '/service' },
  { label: 'nav.crm', pages: CRM_PAGES, section: '/crm' },
  { label: 'nav.tasks', section: '/tasks', pages: [{ href: '/tasks', label: 'tasks.nav.board', perm: 'tasks:read' },
    { href: '/tasks/my-work', label: 'ops.nav.myWork', perm: 'tasks:read' }, { href: '/tasks/routines', label: 'ops.nav.routines', perm: 'routines:setup' }] },
  { label: 'nav.purchases', pages: PURCHASES_PAGES, section: '/purchases' },
  { label: 'nav.stock', pages: STOCK_PAGES, section: '/stock' },
  { label: 'nav.accounts', pages: ACCOUNTS_PAGES, section: '/accounts' },
  { label: 'nav.hr', pages: HR_PAGES, section: '/hr' },
  { label: 'nav.gst', pages: GST_PAGES },
  { label: 'nav.masters', pages: MASTERS_PAGES },
  { label: 'nav.admin', pages: ADMIN_PAGES, section: '/admin' },
];

/** May this person open the page? */
export const allowed = (page: NavPage, permissions: readonly string[]): boolean =>
  (page.perm === null || permissions.includes(page.perm)) && (page.also === undefined || permissions.includes(page.also));

/** The one page of a section's menu that `path` is on: of those it's at or under, the closest, so /accounts/bank isn't
 * marked beside /accounts/bank/reconciliation (e2e-2 on #470). */
export const currentHref = (hrefs: readonly string[], path: string): string | undefined =>
  hrefs.filter((h) => path === h || path.startsWith(`${h}/`)).toSorted((a, b) => b.length - a.length)[0];

/** The pages of one area this person may open, each once (a page offered under either of two keys is listed twice). */
export const pagesFor = (item: NavItem, permissions: readonly string[]): NavPage[] =>
  item.pages.filter((p, i, all) => allowed(p, permissions) && all.findIndex((q) => q.href === p.href && allowed(q, permissions)) === i);

/** The menu one person sees: each entry they can use at all, pointing at the first of its pages they may open. */
export function menuFor(items: readonly NavItem[], permissions: readonly string[]): MenuEntry[] {
  return items.flatMap((item) => {
    const page = item.pages.find((p) => allowed(p, permissions));
    if (page === undefined) return [];
    return [{ href: page.href, label: item.label, ...(item.section === undefined ? {} : { section: item.section }) }];
  });
}

/** How closely `path` falls under `prefix`: its length when the path is it or under it, else -1. Home ('/') matches only itself. */
const depth = (prefix: string, path: string): number =>
  path === prefix || (prefix !== '/' && path.startsWith(`${prefix}/`)) ? prefix.length : -1;
const reach = (item: NavItem, path: string): number =>
  Math.max(item.section === undefined ? -1 : depth(item.section, path), ...item.pages.map((p) => depth(p.href, path)));

/** The menu area the screen at `path` belongs to: the entry with the closest page or section, so /admin/items is
 * Masters, not Admin, and /accounts/gst/gstr1 is GST. Undefined off every area (/account/sessions). */
export function areaOf(path: string, items: readonly NavItem[] = NAV): NavItem | undefined {
  let best: NavItem | undefined;
  let bestDepth = -1;
  for (const item of items) {
    const d = reach(item, path);
    if (d > bestDepth) { best = item; bestDepth = d; }
  }
  return best;
}
