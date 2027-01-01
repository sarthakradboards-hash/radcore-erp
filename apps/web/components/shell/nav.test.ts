import { expect, it } from 'vitest';
import { ACCOUNTS_PAGES, ADMIN_PAGES, allowed, areaOf, currentHref, GST_PAGES, MASTERS_PAGES, menuFor, NAV, pagesFor, PURCHASES_PAGES, SALES_PAGES, type NavItem } from './nav.ts';
import { QUICK_BILL_NEEDS } from '../../app/(app)/sales/quick-bill/shared.ts';

const items: NavItem[] = [
  { label: 'nav.home', pages: [{ href: '/', label: 'nav.home', perm: null }] },
  { label: 'nav.home', pages: [{ href: '/sales', label: 'nav.home', perm: 'sales:read' }] },
  { label: 'nav.admin', pages: [{ href: '/admin/users', label: 'nav.home', perm: 'users:read' }] },
];

it('shows only the entries the person may use (RC-151)', () => {
  expect(menuFor(items, ['sales:read']).map((e) => e.href)).toEqual(['/', '/sales']);
  expect(menuFor(items, []).map((e) => e.href)).toEqual(['/']);
  expect(menuFor(items, ['sales:read', 'users:read'])).toHaveLength(3);
});

it('never matches a permission by prefix', () => {
  expect(menuFor(items, ['sales:reader', 'users'])).toHaveLength(1);
});

it('every page links within the app', () => {
  expect(NAV.flatMap((i) => i.pages).every((p) => p.href.startsWith('/') && !p.href.startsWith('//'))).toBe(true);
});

it('sends Admin to the first admin page the person may open, whichever key they hold', () => {
  const admin = (permissions: string[]) => menuFor(NAV, permissions).find((e) => e.label === 'nav.admin')?.href;
  expect(admin(['session:read'])).toBeUndefined();
  expect(admin(['users:read', 'roles:read', 'audit:read'])).toBe('/admin/users');
  expect(admin(['roles:read'])).toBe('/admin/roles');
  // The owner (RAD-35): the audit trail alone.
  expect(admin(['audit:read', 'pii:read', 'pay:read'])).toBe('/admin/audit');
});

it('lists every admin page with the key its screen reads', () => {
  expect(ADMIN_PAGES.map((p) => [p.href, p.perm])).toEqual([
    ['/admin/users', 'users:read'], ['/admin/roles', 'roles:read'], ['/admin/permissions', 'roles:read'],
    ['/admin/sessions', 'users:read'], ['/admin/audit', 'audit:read'], ['/admin/company', 'company:read'],
    ['/admin/settings', 'settings:read'], ['/admin/number-series', 'settings:read'], ['/admin/integrations', 'integrations:read'], ['/admin/whatsapp', 'integrations:manage'],
  ]);
});

it('lists the masters apart from Admin, with the key each screen reads (RAD-176)', () => {
  expect(MASTERS_PAGES.map((p) => [p.href, p.perm])).toEqual([
    ['/admin/parties', 'parties:read'], ['/admin/items', 'items:read'], ['/admin/locations', 'locations:read'],
    ['/admin/price-lists', 'prices:read'], ['/admin/price-approvals', 'prices:approve'],
    ['/admin/discount-limits', 'prices:read'], ['/admin/po-limits', 'purchasing:approve'],
    ['/admin/gst-rates', 'gst:read'], ['/admin/rcm-rules', 'gst:read'],
    ['/admin/workshop', 'jobs:setup'], ['/admin/workshop/parts', 'jobs:setup'],
  ]);
  // Counter staff read parties and items but manage no users: Masters, and no Admin.
  const labels = menuFor(NAV, ['locations:read', 'items:read', 'parties:read']).map((e) => e.label);
  expect(labels).toContain('nav.masters');
  expect(labels).not.toContain('nav.admin');
  expect(menuFor(NAV, ['locations:read']).find((e) => e.label === 'nav.masters')?.href).toBe('/admin/locations');
});

it('lists the GST returns and payments as part of Accounts (RAD-220)', () => {
  expect(GST_PAGES.map((p) => [p.href, p.perm])).toEqual([
    ['/accounts/gst/gstr1', 'gst:returns'], ['/accounts/gst/gstr3b', 'gst:returns'], ['/accounts/gst/filings', 'gst:returns'],
    ['/accounts/gst/filings/approvals', 'books:unlock'], ['/accounts/gst/payments', 'payments:read'],
  ]);
  expect(menuFor(NAV, ['gst:returns']).map((e) => [e.label, e.href])).toEqual([['nav.home', '/'], ['nav.accounts', '/accounts/gst/gstr1'], ['nav.dashboard', '/dashboard/accounts']]);
});

it('puts each screen in the area with the closest page: Masters wins inside /admin, and GST is Accounts', () => {
  expect(['/', '/admin/users', '/admin/items', '/admin/items/abc', '/admin/price-lists/x', '/accounts/journal',
    '/accounts/gst/gstr3b', '/accounts/gst/filings/approvals', '/accounts/gst/payments', '/account/sessions', '/elsewhere']
    .map((p) => areaOf(p)?.label)).toEqual(['nav.home', 'nav.admin', 'nav.masters', 'nav.masters', 'nav.masters',
    'nav.accounts', 'nav.accounts', 'nav.accounts', 'nav.accounts', undefined, undefined]);
});

it('marks Admin current on any admin page, and Home only on /', () => {
  const [home, admin] = menuFor(NAV, ['audit:read']);
  expect(home?.href).toBe('/');
  expect(admin?.href).toBe('/admin/audit');
  expect(['/', '/admin/users', '/admin/audit', '/administer'].map((p) =>
    [home !== undefined && areaOf(p)?.label === home.label, admin !== undefined && areaOf(p)?.label === admin.label]))
    .toEqual([[true, false], [false, true], [false, true], [false, false]]);
});

it('shows Accounts on journal:read, opening the journal, and marks it current on its pages only (RAD-100)', () => {
  expect(ACCOUNTS_PAGES.map((p) => [p.href, p.perm])).toEqual([['/accounts/journal', 'journal:read'], ['/accounts/journal/approvals', 'journal:approve'], ['/accounts/chart', 'journal:read'],
    ['/accounts/reports/trial-balance', 'reports:read'], ['/accounts/reports/profit-and-loss', 'reports:read'], ['/accounts/reports/balance-sheet', 'reports:read'],
    ['/accounts/reports/cash-book', 'reports:read'], ['/accounts/reports/stock-valuation', 'reports:read'], ['/accounts/reports/profit', 'reports:read'], ['/accounts/reports/sales', 'reports:read'], ['/accounts/reports/hsn-summary', 'reports:read'], ['/accounts/reports/purchase-register', 'reports:read'],
    ['/accounts/reports/ledger', 'reports:read'], ['/accounts/reports/party-ledger', 'reports:read'], ['/accounts/reports/day-book', 'reports:read'],
    ['/accounts/reports/ageing', 'reports:read'],
    ['/accounts/collect', 'receivables:read'], ['/accounts/to-pay', 'reports:read'],
    ['/accounts/payments', 'payments:read'], ['/accounts/bank', 'bank:read'], ['/accounts/bank/reconciliation', 'bank:read'], ['/accounts/payments/approvals', 'payments:approve'], ['/accounts/transfers', 'payments:read'], ['/accounts/expenses', 'expenses:read'], ['/accounts/expenses/approvals', 'payments:approve'], ['/accounts/tds', 'tds:read'], ['/accounts/tds/rates', 'tds:read'], ['/accounts/period', 'books:lock'],
    ['/accounts/period/approvals', 'books:unlock'], ['/accounts/expense-categories', 'journal:read'], ['/accounts/agents', 'agents:read'],
    ['/accounts/vyapar', 'migration:write'], ['/accounts/vyapar/opening', 'reports:read'], ['/accounts/vyapar/documents', 'reports:read'],
    ['/accounts/vyapar/compare', 'reports:read']]);
  const accounts = menuFor(NAV, ['journal:read']).find((e) => e.label === 'nav.accounts');
  expect(accounts?.href).toBe('/accounts/journal');
  expect(menuFor(NAV, ['users:read']).some((e) => e.label === 'nav.accounts')).toBe(false);
  expect(['/accounts/chart', '/accounts/journal/new', '/account/sessions'].map((p) => accounts !== undefined && areaOf(p)?.label === accounts.label))
    .toEqual([true, true, false]);
});

it('offers the walk-in form to whoever may write leads (RAD-123)', () => {
  expect(NAV.find((e) => e.label === 'nav.crm')?.pages.find((p) => p.href === '/crm/walk-in')?.perm).toBe('leads:write');
});

it('shows Sales on sales:read, opening quotes, and marks it current on its pages only (RAD-125)', () => {
  expect(SALES_PAGES.map((p) => [p.href, p.perm])).toEqual([['/sales/quotes', 'sales:read'], ['/sales/orders', 'sales:read'], ['/sales/deliveries', 'sales:read'],
    ['/sales/delivery-returns', 'sales:read'], ['/sales/invoices', 'sales:read'], ['/sales/credit-notes', 'sales:read'],
    ['/sales/quick-bill', 'invoices:write'], ['/sales/test-rides', 'bookings:read'], ['/sales/bookings', 'bookings:read'],
    ['/sales/online-orders', 'online_orders:review'], ['/sales/approvals', 'sales:override'], ['/sales/approvals', 'credit_notes:approve']]);
  const sales = menuFor(NAV, ['sales:read']).find((e) => e.label === 'nav.sales');
  expect(sales?.href).toBe('/sales/quotes');
  expect(menuFor(NAV, ['journal:read']).some((e) => e.label === 'nav.sales')).toBe(false);
  expect(['/sales/orders/abc', '/sales/quotes/new', '/accounts/journal'].map((p) => sales !== undefined && areaOf(p)?.label === sales.label))
    .toEqual([true, true, false]);
});

it('shows Purchases on purchasing:read, opening the orders, with the goods receipts among its pages and current on them (RAD-143)', () => {
  expect(PURCHASES_PAGES.map((p) => [p.href, p.perm])).toEqual([['/purchases/orders', 'purchasing:read'], ['/purchases/receipts', 'purchasing:read'],
    ['/purchases/bills', 'purchasing:read'], ['/purchases/returns', 'purchasing:read'], ['/purchases/shipments', 'purchasing:read'], ['/purchases/approvals', 'purchasing:approve'], ['/purchases/bills/approvals', 'bills:approve']]);
  // Someone who only approves bills is taken straight to their queue.
  expect(menuFor(NAV, ['bills:approve']).find((e) => e.label === 'nav.purchases')?.href).toBe('/purchases/bills/approvals');
  const purchases = menuFor(NAV, ['purchasing:read']).find((e) => e.label === 'nav.purchases');
  expect(purchases?.href).toBe('/purchases/orders');
  expect(menuFor(NAV, ['sales:read']).some((e) => e.label === 'nav.purchases')).toBe(false);
  expect(['/purchases/receipts/new', '/purchases/orders', '/sales/orders'].map((p) => purchases !== undefined && areaOf(p)?.label === purchases.label)).toEqual([true, true, false]);
});

it('marks only the closest page of a section as current (e2e-2 on #470)', () => {
  const hrefs = ['/accounts/bank', '/accounts/bank/reconciliation', '/accounts/journal'];
  expect(currentHref(hrefs, '/accounts/bank/reconciliation')).toBe('/accounts/bank/reconciliation');
  expect(currentHref(hrefs, '/accounts/journal/abc')).toBe('/accounts/journal');
  expect(currentHref(hrefs.slice(0, 1), '/accounts/bank/reconciliation')).toBe('/accounts/bank');
  expect(currentHref(hrefs, '/accounts/banking')).toBeUndefined();
});

it('offers quick bill only with every key its page asks for', () => {
  const page = SALES_PAGES.find((p) => p.href === '/sales/quick-bill');
  expect(page !== undefined && allowed(page, ['invoices:write'])).toBe(false);
  expect(page !== undefined && allowed(page, [...QUICK_BILL_NEEDS])).toBe(true);
});

it('offers expense categories only with both of its keys (e2e-playwright on #466)', () => {
  const page = ACCOUNTS_PAGES.find((p) => p.href === '/accounts/expense-categories');
  expect(page !== undefined && allowed(page, ['journal:read'])).toBe(false);
  expect(page !== undefined && allowed(page, ['journal:read', 'expenses:read'])).toBe(true);
});

it('offers the move from Vyapar only with both of its keys (the run, and the upload)', () => {
  const page = ACCOUNTS_PAGES.find((p) => p.href === '/accounts/vyapar');
  expect(page !== undefined && allowed(page, ['migration:write'])).toBe(false);
  expect(page !== undefined && allowed(page, ['import_files:write', 'migration:write'])).toBe(true);
});

it('offers the bank page only with both of its keys (e2e-2 on #439)', () => {
  const bank = ACCOUNTS_PAGES.find((p) => p.href === '/accounts/bank');
  expect(bank !== undefined && allowed(bank, ['bank:read'])).toBe(false);
  expect(bank !== undefined && allowed(bank, ['bank:read', 'money_accounts:read'])).toBe(true);
});

it('offers the dashboard on reports:read, gst:returns or the key of a module dashboard (RAD-176, RAD-211)', () => {
  const dash = (permissions: string[]) => menuFor(NAV, permissions).find((e) => e.label === 'nav.dashboard')?.href;
  expect(dash(['reports:read'])).toBe('/dashboard');
  expect(dash(['gst:returns'])).toBe('/dashboard/accounts');
  expect(dash(['sales:dashboard'])).toBe('/dashboard/sales');
  expect(dash(['sales:read', 'cost:read'])).toBeUndefined();
  expect(dash(['employees:read'])).toBe('/dashboard/hr');
  expect(dash(['cost:read'])).toBeUndefined();
});

it("lists an area's pages the person may open, a page offered on either of two keys once (RAD-176 sidebar)", () => {
  const dashboard = NAV.find((i) => i.label === 'nav.dashboard')!;
  expect(pagesFor(dashboard, ['reports:read', 'gst:returns']).map((p) => p.href)).toEqual(['/dashboard', '/dashboard/accounts']);
  expect(pagesFor(dashboard, ['gst:returns']).map((p) => p.href)).toEqual(['/dashboard/accounts']);
  expect(pagesFor(dashboard, ['cost:read'])).toEqual([]);
  const gst = NAV.find((i) => i.label === 'nav.accounts')!;
  expect(pagesFor(gst, ['gst:returns', 'payments:read']).filter((p) => p.menu === 'nav.gst').map((p) => p.href)).toEqual(['/accounts/gst/gstr1', '/accounts/gst/gstr3b', '/accounts/gst/filings', '/accounts/gst/payments']);
});
