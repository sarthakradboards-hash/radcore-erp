// Every web page, looked at for faults a person would see (coordinator, 30 Dec). It finds; it changes nothing: writes to the api are cut.
// SWEEP=pages|buttons|narrow|roles|dialogs|lines, SHARD=1/3. Findings go to shots/findings-*.jsonl, one per line; the test itself fails only if the sweep breaks.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { pageOf, WEB_PAGES } from '@radcore/lib-platform';
import { isCancelledApiGet, isCancelledRscPrefetch, isCutOnPurpose } from './fixtures.ts';
import { approve, batchId, behind, CHASSIS, draftDelivery, ids, item, receive, seed, sell } from './o250.ts';
import { call, enc, sql, today } from './o3.ts';
import { NAV } from '../apps/web/components/shell/nav.ts';
import { apiSignIn, builtInRoles, seedPaidMonth, seedPerson, seedRole } from './people.ts';

const MODE = process.env['SWEEP'] ?? 'pages', [SHARD = 1, SHARDS = 1] = (process.env['SHARD'] ?? '1/1').split('/').map(Number);
const ONLY = process.env['SWEEP_ONLY'];
const SHOTS = 'e2e/shots';
mkdirSync(SHOTS, { recursive: true });
type Visit = { template: string; path: string; note: string };

/** The row of `table` with the most rows hanging off it, among the newest that match: the fullest document of its kind. */
async function fullest(table: string, where = 'true', id = 'id'): Promise<string | null> {
  try {
    const kids = await sql(`select c.conrelid::regclass::text child, a.attname col from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and c.confrelid = $1::regclass and array_length(c.conkey, 1) = 1`, [`radcore.${table}`]) as { child: string; col: string }[];
    const score = kids.map((k) => `(select count(*) from ${k.child} x where x."${k.col}" = t.id)`).join(' + ') || '0';
    const [r] = await sql(`select ${id} v from (select * from radcore.${table} where ${where} order by id desc limit 300) t order by (${score === '0' ? 'select 0' : score}) desc limit 1`);
    return r === undefined ? null : String(r['v']);
  } catch (e) { console.log('NO ROW', table, where, String(e).slice(0, 160)); return null; }
}
const one = async (text: string) => { try { const [r] = await sql(text); return r === undefined ? null : String(Object.values(r)[0]); } catch (e) { console.log('NO ROW', text.slice(0, 80), String(e).slice(0, 160)); return null; } };

/** The records the repo's journeys don't leave behind. Each on its own, so one that fails leaves the others. */
async function fillGaps(browser: Browser, baseURL: string) {
  await seed(browser, baseURL);
  await behind(browser, baseURL, async (r, o) => {
    const make = async (what: string, work: () => Promise<unknown>) => { try { await work(); console.log('MADE', what); } catch (e) { console.log('NOT MADE', what, String(e).slice(0, 300)); } };
    const read = <T>(path: string, id: string) => call<T>(r, 'get', `${path}/${id}?input=${enc({ id })}`);
    const plain = item('plain').id, b1 = await batchId(plain, 'B1'), one = { batches: [{ batchId: b1, qty: '1' }], serials: [] };
    const money = (await call<{ items: { id: string; name: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${enc({})}`)).items;
    const cash = money.find((m) => m.cash)!.id, line = { itemId: plain, qty: '2', rate: '100.00', discountPercent: '0' };
    const order = { partyId: ids.buyer, businessDate: today, notes: 'E2E: call before coming', lines: [line, { ...line, qty: '1' }] };
    await make('money transfer', () => call(r, 'post', '/transfers', { fromAccountId: cash, toAccountId: money.find((m) => !m.cash)!.id, amount: '500.00', businessDate: today, reference: 'SLIP 1' }));
    await make('order draft', () => call(r, 'post', '/sales/orders', order));
    await make('quote sent', async () => { const q = await call<{ id: string }>(r, 'post', '/sales/quotes', { ...order, validUntil: today }); await call(r, 'post', `/sales/quotes/${q.id}/send`, { id: q.id }); });
    await make('delivery draft', () => draftDelivery(r, [{ itemId: plain, qty: '1', batch: b1 }]));
    await make('invoice draft', async () => {
      const id = await draftDelivery(r, [{ itemId: plain, qty: '1', batch: b1 }]);
      await call(r, 'post', `/sales/deliveries/${id}/post`, { id });
      const d = await read<{ lines: { id: string }[] }>('/sales/deliveries', id);
      await call(r, 'post', '/sales/invoices', { partyId: ids.buyer, businessDate: today, notes: null, lines: [{ deliveryLineId: d.lines[0]!.id, qty: '1' }] });
    });
    for (const live of [false, true]) await make(`delivery return ${live ? 'posted' : 'draft'}`, async () => {
      const id = await draftDelivery(r, [{ itemId: plain, qty: '1', batch: b1 }]);
      await call(r, 'post', `/sales/deliveries/${id}/post`, { id });
      const d = await read<{ lines: { id: string }[] }>('/sales/deliveries', id);
      const back = await call<{ id: string }>(r, 'post', '/sales/delivery-returns', { deliveryId: id, locationId: ids.store, businessDate: today, reason: 'E2E: the buyer changed their mind', notes: null, lines: [{ deliveryLineId: d.lines[0]!.id, qty: '1', ...one, conditions: ((one as { serials?: string[] }).serials ?? []).map((serialNo) => ({ serialNo, condition: 'used' })) }] });
      if (live) await call(r, 'post', `/sales/delivery-returns/${back.id}/post`, { id: back.id });
    });
    await make('scooter coming back', async () => {
      const serials = [`S${CHASSIS[2]!}`], batch = await batchId(item('scooter').id, 'B1');
      const id = await draftDelivery(r, [{ itemId: item('scooter').id, qty: '1', batch, serials }]); await call(r, 'post', `/sales/deliveries/${id}/post`, { id });
      const d = await read<{ lines: { id: string }[] }>('/sales/deliveries', id);
      await call(r, 'post', '/sales/delivery-returns', { deliveryId: id, locationId: ids.store, businessDate: today, reason: 'E2E: a scooter back', notes: null,
        lines: [{ deliveryLineId: d.lines[0]!.id, qty: '1', batches: [{ batchId: batch, qty: '1' }], serials, conditions: [{ serialNo: serials[0], condition: 'damaged' }] }] });
    });
    for (const live of [false, true]) await make(`credit note ${live ? 'posted' : 'draft'}`, async () => {
      const invoiceId = (await sell(r, plain, ids.store, b1, '1')).invoice.id, inv = await read<{ lines: { id: string }[] }>('/sales/invoices', invoiceId);
      const cn = await call<{ id: string }>(r, 'post', '/sales/credit-notes', { invoiceId, kind: 'value', businessDate: today, locationId: null, reason: 'E2E: a rebate', refund: null, lines: [{ invoiceLineId: inv.lines[0]!.id, taxable: '10.00' }] });
      if (live) { await call(r, 'post', `/sales/credit-notes/${cn.id}/approval`, { id: cn.id }); await approve(o, 'credit-note', cn.id); }
    });
    await make('adjustment draft', () => call(r, 'post', '/stock/adjustments', { locationId: ids.store, businessDate: today, reason: 'E2E: found', lines: [{ itemId: plain, qty: '1', direction: 'in', condition: null, ...one }] }));
    // Merged 1 January: goods found wait for approval with their batch named (#1070), a refund (#1111), rejects to re-inspect and one done (#1068).
    await make('goods found, waiting', async () => {
      const { id } = await call<{ id: string }>(r, 'post', '/stock/adjustments', { locationId: ids.store, businessDate: today, reason: 'E2E: found, sent for approval', lines: [{ itemId: plain, qty: '2', direction: 'in', condition: null, batches: [{ batchId: b1, qty: '2' }], serials: [] }] });
      await call(r, 'post', `/stock/adjustments/${id}/approval`, { id });
    });
    await make('refund', async () => {
      const paid = await call<{ id: string }>(r, 'post', '/payments', { kind: 'receipt', partyId: ids.buyer, businessDate: today, amount: '300.00', accountId: cash });
      await call(r, 'post', '/payments', { kind: 'refund', partyId: ids.buyer, businessDate: today, amount: '120.00', accountId: cash, refundOf: paid.id });
    });
    await make('rejects to re-inspect, and one done', async () => {
      await receive(plain, ids.rejects, [{ no: 'R1', qty: '5' }]);
      await call(r, 'post', '/stock/transfers/requalify', { fromId: ids.rejects, toId: ids.store, businessDate: today, reason: 'E2E: only the box was torn', condition: 'used', lines: [{ itemId: plain, qty: '2', batches: [{ batchId: await batchId(plain, 'R1'), qty: '2' }], serials: [] }] });
    });
    await make('payslip with a link', async () => {
      const [who] = await sql('select id from radcore.employees where active order by id limit 1');
      const [slip] = await seedPaidMonth('2019-05', [{ employeeId: String(who!['id']), net: '21000.00', account: false }]);
      await sql(`insert into radcore.public_links (action, record_table, record_id, token_hash, expires_at) values ('payroll.payslip', 'payslips', $1, $2, now() + interval '1 day')`, [slip, createHash('sha256').update(randomBytes(32)).digest('hex')]);
    });
    await make('booking', async () => {
      const so = await call<{ id: string }>(r, 'post', '/sales/orders', { ...order, lines: [{ ...line, itemId: item('scooter').id, qty: '1' }] });
      await call(r, 'post', `/sales/orders/${so.id}/confirm`, { id: so.id });
      await call(r, 'post', '/sales/bookings', { orderLineId: (await read<{ lines: { id: string }[] }>('/sales/orders', so.id)).lines[0]!.id, serialNo: `S${CHASSIS[0]!}`, advance: { amount: '50.00', accountId: cash, businessDate: today } });
    });
    for (const live of [false, true]) await make(`supplier return ${live ? 'posted' : 'draft'}`, async () => {
      const old = await read<{ supplierId: string; locationId: string; lines: { receiptLineId: string; batches: { batchId: string }[]; serials: string[] }[] }>('/purchasing/returns', (await fullest('supplier_returns', "status = 'cancelled'"))!);
      const l = old.lines.find((x) => x.serials.length === 0)!;
      const again = await call<{ id: string }>(r, 'post', '/purchasing/returns', { supplierId: old.supplierId, locationId: old.locationId, businessDate: today, reason: 'E2E: wrong size', notes: null,
        lines: [{ receiptLineId: l.receiptLineId, qty: '1', batches: [{ batchId: l.batches[0]!.batchId, qty: '1' }], serials: [] }] });
      if (live) await call(r, 'post', `/purchasing/returns/${again.id}/post`, { id: again.id });
    });
    // Merged 2 January: an agent (#1224), a manual journal (#1243) and a supplier payment past the day's limit (#1205), both waiting.
    await make('agent', () => call(r, 'put', `/agents/${ids.supplier}`, { partyId: ids.supplier, basis: 'percent', figure: '2.5', active: true, version: null }));
    await make('journal waiting', async () => {
      const [debit, credit] = await sql("select id from radcore.accounts where control_kind = 'none' and active and type = 'expense' order by name limit 2");
      const made = await call<{ status: string }>(r, 'post', '/journal', { businessDate: today, reason: 'E2E: moved to the right head', lines: [{ accountId: debit!['id'], debit: '250.00' }, { accountId: credit!['id'], credit: '250.00' }] });
      expect(made.status).toBe('pending_approval');
    });
    await make('supplier payment waiting', () => call(r, 'post', '/payments', { kind: 'payment', partyId: ids.supplier, businessDate: today, amount: '10500.00', accountId: money.find((m) => !m.cash)!.id, reference: 'E2E NEFT 1' }));
    // What only a Vyapar file makes is put in place as an import leaves it.
    await make('day compared', async () => {
      await sql("insert into radcore.reconciliation_days (business_date, status, run_id, compared_at) values ('2026-05-31', 'compared', gen_random_uuid(), now()) on conflict do nothing");
      await sql(`insert into radcore.reconciliation_runs (business_date, figure, name, issue, vyapar, radcore, needs_reason) values ('2026-05-31', 'sales.taxable', '', null, 1200, 1200, false), ('2026-05-31', 'document.sales', 'INV-7', 'amount', 1000, 900, true)`);
    });
    await make('merged customer', async () => {
      const two = []; for (const name of ['E2E kept customer', 'E2E same customer, entered twice']) two.push((await call<{ id: string }>(r, 'post', '/parties', { name, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id);
      await sql('update radcore.parties set merged_into = $2, active = false where id = $1', [two[1], two[0]]);
    });
    await make('import shipment', async () => {
      const [gr] = await sql("select r.id from radcore.goods_receipts r where r.status = 'posted' and not exists (select 1 from radcore.import_shipment_receipts s where s.receipt_id = r.id) order by r.id desc limit 1");
      const [sh] = await sql("insert into radcore.import_shipments (business_date, reference, notes) values (current_date, 'E2E-BOL-SHANGHAI-NHAVASHEVA-2026-0001', 'E2E: one container of frames') returning id");
      await sql('insert into radcore.import_shipment_receipts (shipment_id, receipt_id) values ($1, $2)', [sh!['id'], gr!['id']]);
      await sql("insert into radcore.import_shipment_costs (shipment_id, line_no, kind, amount, note) values ($1, 1, 'freight', 125000.50, 'Ocean freight'), ($1, 2, 'duty', 48200, 'Bill of entry, customs duty and social welfare surcharge'), ($1, 3, 'clearing', 9500, null)", [sh!['id']]);
    });
    await make('opening balances', () => sql("insert into radcore.opening_balances (kind, business_date) values ('balances', '2026-05-31')"));
    await make('opening invoice', async () => {
      const [doc] = await sql(`insert into radcore.opening_invoices (party_id, business_date, number, document_date, total, due_date, place_of_supply) values ($1, '2026-05-31', 'VY-7', '2026-05-01', 1050, '2026-05-31', '27') returning id`, [ids.buyer]);
      await sql('insert into radcore.opening_invoice_lines (document_id, line_no, gst_rate, taxable, tax) values ($1, 1, 5, 1000, 50)', [doc!['id']]);
    });
  });
}

async function visits(): Promise<{ all: Visit[]; missing: string[] }> {
  const all: Visit[] = [], missing: string[] = [];
  const add = (template: string, id: string | null, note = '', path = template.replace(/\[[^\]]+\]/, id ?? '')) => { if (id === null) missing.push(`${template} ${note}`); else all.push({ template, path, note }); };
  const docs: [string, string, string?][] = [['/accounts/expenses/[id]', 'expenses'], ['/purchases/bills/[id]', 'purchase_bills'], ['/purchases/receipts/[id]', 'goods_receipts'], ['/purchases/returns/[id]', 'supplier_returns'],
    ['/sales/credit-notes/[id]', 'credit_notes'], ['/sales/deliveries/[id]', 'deliveries'], ['/sales/delivery-returns/[id]', 'delivery_returns'], ['/sales/invoices/[id]', 'invoices'], ['/stock/adjustments/[id]', 'stock_adjustments'],
    ['/stock/counts/[id]', 'stock_counts'], ['/purchases/orders/[id]', 'purchase_orders', 'placed'], ['/sales/orders/[id]', 'sales_orders', 'confirmed'], ['/sales/quotes/[id]', 'sales_quotes', 'sent']];
  for (const [t, table, live = 'posted'] of docs) {
    add(t, await fullest(table, `status = '${live}'`), live);
    const draft = await fullest(table, `status = 'draft'`);
    add(t, draft, 'draft');
    if ((WEB_PAGES as readonly string[]).includes(`${t}/edit`)) add(`${t}/edit`, draft);
    if (t === '/purchases/receipts/[id]') add(`${t}/qc`, draft);
    const off = await fullest(table, `status = 'cancelled'`);
    if (off !== null) add(t, off, 'cancelled');
  }
  for (const [t, table, where] of [['/accounts/journal/[id]', 'journal_entries'], ['/accounts/payments/[id]', 'payments', "kind = 'receipt'"], ['/accounts/transfers/[id]', 'transfers'], ['/accounts/vyapar/opening/[id]', 'opening_balances'],
    ['/admin/items/[id]', 'items'], ['/admin/parties/[id]', 'parties'], ['/admin/price-lists/[id]', 'price_lists'], ['/crm/leads/[id]', 'leads'], ['/crm/leads/[id]/quote', 'leads'], ['/hr/employees/[id]', 'employees'], ['/hr/attendance/[id]', 'employees'],
    ['/sales/bookings/[id]', 'vehicle_bookings'], ['/stock/job-work/[id]', 'job_work_challans'], ['/stock/job-work/receipts/[id]', 'job_work_receipts'], ['/stock/transfers/[id]', 'stock_transfers'], ['/stock/units/[id]', 'units'], ['/workshop/jobs/[id]', 'jobs']] as const) add(t, await fullest(table, where));
  add('/accounts/payments/[id]', await fullest('payments', "kind = 'payment'"), 'paid out');
  add('/accounts/payments/[id]', await fullest('payments', "kind = 'refund'"), 'refund');
  add('/stock/adjustments/[id]', await one(`select id from radcore.stock_adjustments where reason = 'E2E: found, sent for approval' limit 1`), 'goods found, waiting');
  add('/stock/transfers/[id]', await one(`select id from radcore.stock_transfers where reason = 'E2E: only the box was torn' limit 1`), 're-inspected');
  add('/workshop/jobs/[id]', await one(`select job_id from radcore.estimates order by id desc limit 1`), 'with an estimate');
  add('/accounts/collect/[partyId]', await one(`select party_id from radcore.invoices where status = 'posted' group by 1 order by count(*) desc limit 1`));
  add('/accounts/vyapar/compare/[date]', await one(`select to_char(max(business_date), 'YYYY-MM-DD') from radcore.reconciliation_days`));
  add('/purchases/shipments/[id]', await one('select id from radcore.import_shipments order by id desc limit 1'));
  add('/sales/deliveries/[id]', await one('select l.delivery_id from radcore.unit_swaps s join radcore.delivery_lines l on l.id = s.delivery_line_id order by s.applied_at desc nulls last limit 1'), 'a serial corrected');
  for (const [t, table] of [['/sales/orders/[id]', 'sales_orders'], ['/sales/invoices/[id]', 'invoices']] as const) add(t, await one(`select id from radcore.${table} where agent_id is not null order by id desc limit 1`), 'with an agent');
  add('/admin/parties/[id]', await one('select merged_into from radcore.parties where merged_into is not null limit 1'), 'kept after a merge');
  add('/admin/parties/[id]', await one('select id from radcore.parties where merged_into is not null limit 1'), 'merged');
  const scooterBack = await one("select id from radcore.delivery_returns where reason = 'E2E: a scooter back' limit 1");
  add('/sales/delivery-returns/[id]', scooterBack, 'a scooter back'); add('/sales/delivery-returns/[id]/edit', scooterBack, 'a scooter back');
  add('/admin/roles/[key]', 'sales'); add('/admin/roles/[key]', 'admin', 'admin');
  const open = await one(`select 'invoice/' || id from radcore.opening_invoices limit 1`) ?? await one(`select 'bill/' || id from radcore.opening_bills limit 1`);
  add('/accounts/vyapar/documents/[type]/[id]', open, '', `/accounts/vyapar/documents/${open}`);
  // Forms that start from a document, beside the empty ones.
  const from = (t: string, key: string, id: string | null) => add(t, id, `from ${key}`, `${t}?${key}=${id}`);
  from('/purchases/receipts/new', 'orderId', await fullest('purchase_orders', "status = 'placed'"));
  from('/purchases/bills/new', 'orderId', await fullest('purchase_orders', "status = 'placed'"));
  from('/sales/credit-notes/new', 'invoiceId', await fullest('invoices', "status = 'posted'"));
  from('/sales/deliveries/new', 'orderId', await fullest('sales_orders', "status = 'confirmed'"));
  from('/sales/delivery-returns/new', 'deliveryId', await fullest('deliveries', "status = 'posted'"));
  from('/stock/job-work/receipts/new', 'challan', await fullest('job_work_challans', "status = 'posted'"));
  from('/stock/transfers/new', 'reinspect', await one(`select m.location_id || '&item=' || m.item_id from radcore.stock_movements m join radcore.locations l on l.id = m.location_id where l.kind = 'rejected' and l.active
    group by m.location_id, m.item_id having sum(case m.direction when 'in' then m.qty when 'out' then -m.qty else 0 end) > 0 limit 1`));
  for (const t of WEB_PAGES) if (!t.includes('[') && t !== '/kit') add(t, '');
  const got = new Set(all.map((v) => v.template));
  for (const t of WEB_PAGES) if (!got.has(t) && t !== '/kit') missing.push(`${t} NOT OPENED AT ALL`);
  return { all: all.sort((a, b) => (a.path < b.path ? -1 : 1)), missing: [...new Set(missing)] };
}

/** Pages for people who aren't signed in: with a real link where one can be made (its token's hash is all the database keeps). */
const OUTSIDE = ['/sign-in', '/invite', '/password-reset', '/password-reset/new', '/enquiry', '/counter', '/l/invoice', '/l/job', '/l/payslip'];
async function tokens(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const token = () => randomBytes(32).toString('base64url'), hash = (s: string) => createHash('sha256').update(s).digest('hex');
  for (const [page, like] of [['/l/invoice', '%invoice%'], ['/l/job', '%job%'], ['/l/payslip', '%payslip%']] as const) {
    const s = token();
    const r = await one(`update radcore.public_links set token_hash = '${hash(s)}', revoked_at = null, revoked_by = null, uses_left = null, expires_at = now() + interval '1 day'
      where id = (select id from radcore.public_links where record_table || action like '${like}' ${page === '/l/payslip' ? "and record_id in (select p.id from radcore.payslips p join radcore.payroll_months m on m.id = p.month_id where m.status = 'paid')" : ''} order by created_at desc limit 1) returning id`);
    if (r !== null) out[page] = s;
  }
  for (const [page, table] of [['/invite', 'invites'], ['/password-reset/new', 'password_resets']] as const) {
    const s = token(), who = await seedPerson('sales');
    if (page === '/invite') await one(`update radcore.users set status = 'invited' where id = '${who.id}' returning id`);
    if (await one(`insert into radcore.${table} (user_id, token_hash, expires_at) values ('${who.id}', '${hash(s)}', now() + interval '1 day') returning id`) !== null) out[page] = s;
  }
  return out;
}

/** What is wrong with the page as it lies now. Runs in the page. */
const look = (page: Page) => page.evaluate(() => {
  const out: { kind: string; what: string }[] = [], say = (kind: string, what: string) => { if (out.length < 400) out.push({ kind, what: what.replace(/\s+/g, ' ').trim().slice(0, 220) }); };
  const wide = document.documentElement.clientWidth;
  const modal = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')].filter((d) => (d as HTMLElement).checkVisibility()).pop();
  const root = (modal ?? document.body) as HTMLElement;
  const seen = (el: Element) => (el as HTMLElement).checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const hiddenForEyes = (el: Element | null): boolean => { for (let e = el; e !== null && e !== document.body; e = e.parentElement) { const s = getComputedStyle(e); if (s.clipPath === 'inset(50%)' || (s.position === 'absolute' && (e as HTMLElement).offsetWidth <= 1)) return true; } return false; };
  /** What of a box can be seen inside the boxes that clip it, and whether a scroller holds it. */
  const clip = (r: DOMRect, el: Element) => {
    let [left, top, right, bottom] = [r.left, r.top, r.right, r.bottom], scroller = false, fixed = getComputedStyle(el).position === 'fixed';
    for (let e = el.parentElement; e !== null && e !== document.documentElement && !fixed; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
        const c = e.getBoundingClientRect();
        if (/auto|scroll/.test(s.overflowX + s.overflowY)) scroller = true;
        left = Math.max(left, c.left); right = Math.min(right, c.right); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom);
      }
      fixed = s.position === 'fixed';
    }
    return { left, top, right, bottom, scroller, gone: right - left < 1 || bottom - top < 1 };
  };
  /** In view on purpose while the rest scrolls under it: the header, a form's save bar. */
  const stays = (el: Element | null): boolean => { for (let e = el; e !== null && e !== root; e = e.parentElement) if (/sticky|fixed/.test(getComputedStyle(e).position)) return true; return false; };
  const name = (el: Element) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? `.${el.className.split(' ').slice(0, 2).join('.')}` : ''} "${(el.getAttribute('aria-label') ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent ?? '').trim().slice(0, 60)}"`;
  const all = [...root.querySelectorAll<HTMLElement>('*')].filter((e) => seen(e) && !hiddenForEyes(e) && !e.closest('svg svg'));

  if (document.documentElement.scrollWidth > wide) {
    const far = all.filter((e) => { const r = e.getBoundingClientRect(), c = clip(r, e); return c.right > wide + 1 && !c.gone; }).slice(-3).map(name);
    say('sideways', `the page is ${document.documentElement.scrollWidth - wide} px too wide: ${far.join('; ')}`);
  }
  for (const e of all) {
    const s = getComputedStyle(e);
    if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && !e.matches('input, textarea, select')) {
      if (/auto|scroll/.test(s.overflowX)) say('scrolls inside', `${name(e).slice(0, 90)} by ${e.scrollWidth - e.clientWidth} px`);
      else if (s.textOverflow === 'ellipsis' && s.overflowX === 'hidden') say('text shortened', `${name(e)}${e.title ? ' (has a title)' : ''}`);
    }
  }
  const controls = all.filter((e) => e.matches('a[href], button, input, select, textarea, summary, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="combobox"], [role="menuitem"]') && !e.matches('.skip-link, input[type="hidden"]'));
  const boxes: { e: HTMLElement; r: { left: number; right: number; top: number; bottom: number } }[] = [];
  for (const e of controls) {
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const c = clip(r, e);
    if ((r.right > wide + 1 || r.left < -1) && !c.scroller) say('control off the page', name(e));
    else if (!c.scroller && (c.right < r.right - 2 || c.left > r.left + 2 || c.bottom < r.bottom - 2 || c.top > r.top + 2)) say('control cut off', name(e));
    if (e.matches('button, a.kit-button, [role="tab"]') && e.scrollWidth > e.clientWidth + 1) say('words wider than their button', name(e));
    if (e.matches('select') && e.clientWidth > 0) {
      const o = (e as HTMLSelectElement).selectedOptions[0]?.textContent ?? '', cx = document.createElement('canvas').getContext('2d')!;
      cx.font = getComputedStyle(e).font;
      if (cx.measureText(o).width > e.clientWidth - 16) say('select cuts its choice', `${name(e)}: ${o}`);
    }
    if (!c.gone && !stays(e)) boxes.push({ e, r: c }); // what shows of it, not what is scrolled out of its box
  }
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
    if (a.e.contains(b.e) || b.e.contains(a.e)) return;
    const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
    if (w > 2 && h > 2) say('controls overlap', `${name(a.e)} and ${name(b.e)}`);
  }));
  const at = window.scrollY;
  for (const { e } of boxes.slice(0, 150)) {
    if (e.matches(':disabled')) continue;
    e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const r = e.getClientRects()[0]!, x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || x > wide || y < 0 || y > innerHeight) continue;
    const top = document.elementFromPoint(x, y);
    if (top !== null && !e.contains(top) && !top.contains(e) && top.closest('label')?.control !== e) say('control covered', `${name(e)} by ${name(top)}`);
  }
  window.scrollTo(0, at);

  // Words: over each other, past the edge, or not for people.
  const words: { text: string; r: { left: number; right: number; top: number; bottom: number } }[] = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const skip = 'script, style, noscript, template, option, datalist, svg';
  for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) {
    const el = n.parentElement!, text = n.textContent ?? '';
    if (text.trim() === '' || el.closest(skip) !== null || !seen(el) || hiddenForEyes(el)) continue;
    const range = document.createRange(); range.selectNodeContents(n);
    for (const r of range.getClientRects()) { const c = clip(r, el); if (!c.gone && !stays(el)) { words.push({ text: text.trim().slice(0, 50), r: c }); if (c.right > wide + 1 && !c.scroller) say('words past the edge', text); } }
    for (const m of text.matchAll(/\d\d-\d\d-\d{4}/g)) { range.setStart(n, m.index); range.setEnd(n, m.index + 10); if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) say('date broken over lines', `${m[0]} in ${name(el)}`); }
    for (const m of text.matchAll(/₹\s?[\d,.]+/g)) { range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length); if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) say('amount broken over lines', `${m[0]} in ${name(el)}`); }
  }
  words.sort((a, b) => a.r.top - b.r.top);
  for (let i = 0; i < words.length; i++) for (let j = i + 1; j < words.length && words[j]!.r.top < words[i]!.r.bottom - 6; j++) {
    const a = words[i]!, b = words[j]!;
    if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 2 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 6) say('words over words', `"${a.text}" / "${b.text}"`);
  }
  const bad: [string, RegExp][] = [['empty value', /\bundefined\b|\bNaN\b|\bnull\b|\[object \w+\]|Invalid Date/], ['id', /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i], ['code word', /\b[a-z]+(_[a-z0-9]+)+\b/],
    ['text key', /\b[a-z]+[a-zA-Z]*(\.[a-z][a-zA-Z]+){2,}\b/], ['right’s key', /\b[a-z_]+:[a-z_]+\b(?!\/\/)/], ['library message', /\b(Zod|TypeError|ReferenceError|Invalid (input|option|string)|Expected (string|number)|Required$|Too (small|big)|Failed to fetch|NetworkError|Internal Server|JSON|HTTP \d)/],
    ['raw date', /\b\d{4}-\d\d-\d\d(T|\b)/], ['placeholder left in', /\{[a-zA-Z]+\}/], ['ticket or rule number', /\b(RAD|RC|ADR)-\d+/]];
  const judge = (text: string, where: string) => { for (const [k, re] of bad) { const m = re.exec(text); if (m !== null) say(`technical words: ${k}`, `"${m[0]}" in ${where}: ${text}`); } };
  for (const line of new Set(root.innerText.split('\n'))) judge(line, 'text');
  for (const e of all) for (const a of ['aria-label', 'title', 'placeholder', 'alt']) { const v = e.getAttribute(a); if (v) judge(v, a); }
  if (/^\s*$/.test(document.title)) say('no page title', location.pathname);
  // State.
  for (const e of all) { if (/^Loading/.test((e.textContent ?? '').trim()) && e.childElementCount === 0) say('still loading', name(e)); if (e.getAttribute('aria-busy') === 'true') say('still loading', name(e)); }
  for (const e of root.querySelectorAll<HTMLElement>('[role="alert"]')) if (seen(e) && e.innerText.trim() !== '') say('alert shown', e.innerText);
  if (/Something went wrong|couldn’t be found|could not be (reached|loaded)|can’t be read|could not be found/i.test(root.innerText)) say('error shown', /.*(Something went wrong|couldn’t be found|could not be (reached|loaded)|can’t be read|could not be found).*/i.exec(root.innerText)![0]);
  if (modal === undefined && document.querySelector('main') !== null && (document.querySelector('main') as HTMLElement).innerText.trim().length < 15) say('page is empty', '');
  if (modal === undefined && document.querySelectorAll('h1').length !== 1) say('headings', `${document.querySelectorAll('h1').length} h1`);
  // Pictures with a shape too close to its ground to be seen.
  const rgb = (s: string) => { const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!; c.fillStyle = s; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data] as [number, number, number, number]; };
  const lum = ([r, g, b]: readonly number[]) => { const f = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!); };
  for (const svg of root.querySelectorAll('svg')) {
    if (!seen(svg) || hiddenForEyes(svg)) continue;
    let ground = [255, 255, 255, 255] as number[];
    for (let e: Element | null = svg.parentElement; e !== null; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c[3] > 200) { ground = c; break; } }
    let best = 0;
    for (const p of svg.querySelectorAll('path, circle, rect, line, polyline, polygon')) { const s = getComputedStyle(p); for (const paint of [s.fill, s.stroke]) if (paint !== 'none' && !paint.startsWith('url')) { const [a, b] = [lum(rgb(paint)), lum(ground)]; best = Math.max(best, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)); } }
    if (best > 0 && best < 1.8) say('picture hardly seen', `${name(svg.closest('button, a') ?? svg.parentElement!)} contrast ${best.toFixed(1)}`);
  }
  return out;
});

/** Listens for what a person can't see: console errors, failed requests, refusals. */
function listen(context: BrowserContext, origin: string) {
  const heard: string[] = [], gets = new Set<string>();
  context.on('request', (r) => { if (r.method() === 'GET') gets.add(r.url()); });
  context.on('console', (m) => { if (m.type() === 'error' && !/^(Failed to load resource:|Web Inspector blocked )/.test(m.text())) heard.push(`console: ${m.text()}`); });
  context.on('weberror', (e) => { const m = e.error().message; if (!isCancelledRscPrefetch(m, origin) && !isCancelledApiGet(m, origin, gets) && !/due to access control checks/.test(m)) heard.push(`uncaught: ${m}`); });
  context.on('requestfailed', (r) => { const m = r.failure()?.errorText ?? ''; if (!isCutOnPurpose(m)) heard.push(`request failed: ${r.method()} ${new URL(r.url()).pathname} (${m})`); });
  context.on('response', (r) => { if (r.status() >= 400) heard.push(`HTTP ${r.status()}: ${r.request().method()} ${new URL(r.url()).pathname}`); });
  return heard;
}
const settle = async (page: Page) => {
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await page.waitForFunction(() => ![...document.querySelectorAll('#main *')].some((e) => e.childElementCount === 0 && /^Loading/.test((e.textContent ?? '').trim()) && (e as HTMLElement).checkVisibility()), undefined, { timeout: 8000 }).catch(() => undefined);
};
const paint = (page: Page, dark: boolean) => page.evaluate((d) => { document.documentElement.dataset['theme'] = d ? 'dark' : 'light'; }, dark);
async function axe(page: Page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
  return violations.map((v) => ({ kind: `accessibility (${v.impact}): ${v.id}`, what: `${v.help}: ${v.nodes.slice(0, 4).map((n) => `${n.target.join(' ')} ${n.html.slice(0, 110)}`).join(' | ')}` }));
}

let plan: Visit[] = [], links: Record<string, string> = {};
const people: Record<string, Awaited<ReturnType<Awaited<ReturnType<typeof apiSignIn>>['storageState']>>> = {};

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(400_000);
  // Once: a failed test starts a new worker, which comes here again when the admin session made at the start has sat idle
  // past its 30 minutes. The records are already in the database.
  if (test.info().workerIndex === 0) await fillGaps(browser, baseURL!);
  const { all, missing } = await visits();
  plan = all.filter((v) => !ONLY || new RegExp(ONLY).test(v.template))
    // By name, not by place in the list: each job makes its own data, so the lists can differ.
    .filter((v) => createHash('sha256').update(v.template + v.note).digest()[0]! % SHARDS === SHARD - 1);
  if (SHARD === 1) console.log('NO RECORD FOR >>', JSON.stringify(missing, null, 1));
  console.log(`PLAN ${MODE} ${SHARD}/${SHARDS}: ${plan.length} of ${all.length} visits`);
  links = await tokens();
  console.log('LINKS MADE FOR >>', Object.keys(links).join(' '));
  await seedRole('sweep_least', 'E2E least rights', ['session:read']);
  for (const role of MODE === 'roles' ? (await builtInRoles()).map((r) => r.key) : MODE === 'narrow' ? ['sweep_least', 'technician', 'sales'] : ['admin']) { const api = await apiSignIn(baseURL!, (await seedPerson(role, { name: `Sweep ${role.replace('sweep_', '')}` })).email); people[role] = await api.storageState(); await api.dispose(); }
});
const writer = (browserName: string, extra = '') => (v: Visit, at: string, found: { kind: string; what: string }[]) => {
  for (const f of found) if (f.kind !== 'dialog') console.log(`F ${JSON.stringify({ b: browserName + extra, page: v.template, note: v.note, at, ...f })}`);
};
const snap = async (page: Page, v: Visit, at: string, found: { kind: string; what: string }[]) => { if (found.some((f) => f.kind === 'words over words' || f.kind === 'dialog fault')) await page.screenshot({ path: `${SHOTS}/${v.template.replace(/\W+/g, '-')}-${at.replace(/\W+/g, '-').slice(0, 40)}-${test.info().project.name}.png`, fullPage: true }); };
/** Reads that go by POST, to keep names out of addresses. */
const READS = /\/(find|exports?|download|print)$/;
async function fresh(browser: Browser, baseURL: string, v: Visit, role: string, width: number) {
  const context = await browser.newContext({ baseURL, viewport: { width, height: 800 }, storageState: OUTSIDE.includes(v.template) ? { cookies: [], origins: [] } : people[role]! });
  // A look must not write: anything but a read is cut before it leaves (signing in and one-time links aside).
  await context.route('**/api/**', (r) => (r.request().method() === 'GET' || READS.test(new URL(r.request().url()).pathname) || /\/(links?|public|invites?|password-resets?)\b/.test(new URL(r.request().url()).pathname) || OUTSIDE.includes(v.template) ? r.fallback() : r.abort('aborted')));
  await context.addInitScript(() => { window.print = () => undefined; }); // Firefox waits on its print window for good
  context.setDefaultNavigationTimeout(30_000); context.setDefaultTimeout(20_000);
  const page = await context.newPage();
  const stuck = setTimeout(() => { console.log(`STUCK ${v.template} ${v.note} ${width}: closed after 3 minutes`); void context.close().catch(() => undefined); }, MODE === 'pages' ? 180_000 : 1_500_000);
  context.on('close', () => clearTimeout(stuck));
  return { context, page, heard: listen(context, new URL(baseURL).origin) };
}
const address = (v: Visit) => (links[v.template] === undefined ? v.path : `${v.path}#token=${links[v.template]}`);

test('pages', async ({ browser, baseURL, browserName }) => {
  test.skip(!MODE.includes('pages')); test.setTimeout(55 * 60_000);
  const put = writer(browserName);
  for (const v of plan) {
    console.log(`AT ${v.template} ${v.note}`);
    const { context, page, heard } = await fresh(browser, baseURL!, v, 'admin', 1366);
    try {
      const began = Date.now();
      const res = await page.goto(address(v));
      if (res !== null && res.status() >= 400) put(v, '1366', [{ kind: 'page answered', what: String(res.status()) }]);
      await settle(page);
      if (Date.now() - began > 8000) put(v, '1366', [{ kind: 'slow to settle', what: `${Date.now() - began} ms` }]);
      put(v, '1366', heard.splice(0).map((what) => ({ kind: 'heard', what })));
      const hrefs = await page.evaluate(() => [...new Set([...document.querySelectorAll('a[href]')].map((a) => (a as HTMLAnchorElement).href))].filter((h) => h.startsWith(location.origin)).map((h) => new URL(h).pathname));
      put(v, '1366', hrefs.filter((h) => pageOf(h) === null && !h.startsWith('/api/')).map((what) => ({ kind: 'link to no page', what })));
      for (const width of [1366, 768, 360, 320]) {
        await page.setViewportSize({ width, height: 800 });
        await page.waitForTimeout(250);
        const ends = width === 1366 || width === 320;
        const faults = await look(page); put(v, String(width), faults); await snap(page, v, String(width), faults);
        if (!ends || browserName !== 'chromium') { put(v, String(width), heard.splice(0).map((what) => ({ kind: 'heard', what }))); continue; }
        put(v, String(width), await axe(page));
        await paint(page, true);
        await page.waitForTimeout(250);
        put(v, `${width} dark`, (await look(page)).filter((f) => f.kind === 'picture hardly seen'));
        put(v, `${width} dark`, (await axe(page)).filter((f) => f.kind.includes('contrast')));
        put(v, String(width), heard.splice(0).map((what) => ({ kind: 'heard', what })));
        await paint(page, false);
        await page.waitForTimeout(150);
        heard.splice(0, heard.length, ...heard.filter((h) => !/Refused to apply a stylesheet|style-src/.test(h))); // WebKit's own, once a picture
      }
    } catch (e) { put(v, '', [{ kind: 'THE SWEEP BROKE HERE', what: String(e) }]); }
    await context.close();
  }
});

/** Every edit page on a real draft (#930), for someone who may read all of it and save none: the card, never the form. */
test('reader', async ({ browser, baseURL, browserName }) => {
  test.skip(!MODE.includes('pages') || SHARD !== 1); test.setTimeout(10 * 60_000);
  await seedRole('sweep_reader', 'E2E reads all', []);
  await sql("insert into radcore.role_grants (role, permission, scope) select 'sweep_reader', permission, scope from radcore.role_grants where role = 'admin' and permission ~ '(:read|^session:.*)$'");
  const api = await apiSignIn(baseURL!, (await seedPerson('sweep_reader', { name: 'Sweep reader' })).email); people['sweep_reader'] = await api.storageState(); await api.dispose();
  const edits = (await visits()).all.filter((v) => v.template.endsWith('/edit')), broken: string[] = [];
  for (const v of edits) {
    const { context, page } = await fresh(browser, baseURL!, v, 'sweep_reader', 1366);
    await page.goto(v.path); await settle(page);
    const title = (await page.locator('#main h1').allInnerTexts()).join(' / '), forms = await page.locator('#main form').count();
    console.log(`READER ${browserName} ${v.template} => ${JSON.stringify({ title, forms })}`);
    if (title !== 'You can’t open this' || forms > 0) broken.push(`${v.template}: "${title}", ${forms} forms`);
    await context.close();
  }
  if (edits.length === 0 || broken.length > 0) throw new Error(`edit pages for a reader (${edits.length} tried):\n${broken.join('\n')}`);
});

test('buttons', async ({ browser, baseURL, browserName }) => {
  test.skip(MODE !== 'buttons'); test.setTimeout(60 * 60_000);
  const put = writer(browserName);
  const pressable = '#main button:not(:disabled), #main [role="tab"], #main summary, main button:not(:disabled)';
  for (const v of plan) {
    const { context, page, heard } = await fresh(browser, baseURL!, v, 'admin', 1366);
    let popups = 0;
    let pressing = false; // axe opens a window of its own
    context.on('page', (p) => { if (p !== page && pressing) { popups += 1; void p.close().catch(() => undefined); } });
    page.on('dialog', (d) => { popups += 1; void (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => undefined); });
    page.on('download', () => { popups += 1; });
    try {
      const open = async () => { await page.goto(address(v)); await settle(page); };
      await open();
      const list = await page.evaluate((s) => {
        const seen = new Set<string>(), out: { n: number; name: string }[] = [];
        [...document.querySelectorAll<HTMLElement>(s)].forEach((e, n) => {
          const name = (e.getAttribute('aria-label') ?? e.textContent ?? '').replace(/\s+/g, ' ').trim(), key = `${e.className}|${name.replace(/[\d₹,.:-]+|(?<=^(?:Review|Remove|Edit|Open|Mark|Change)\b).*/g, '#')}`;
          if (!e.checkVisibility({ visibilityProperty: true }) || seen.has(key) || e.matches('[aria-pressed="true"], [aria-selected="true"], [aria-current]')) return;
          seen.add(key); out.push({ n, name });
        });
        return out.slice(0, 45);
      }, pressable);
      if (list.length === 45) put(v, '1366', [{ kind: 'more buttons than were pressed', what: '45 pressed' }]);
      for (const { n, name } of list) {
        const el = page.locator(pressable).nth(n);
        if (((await el.getAttribute('aria-label', { timeout: 2000 }).catch(() => null)) ?? (await el.textContent({ timeout: 2000 }).catch(() => '')) ?? '').replace(/\s+/g, ' ').trim() !== name) await open();
        heard.length = 0; popups = 0;
        let asked = 0; const count = () => { asked += 1; };
        page.on('request', count);
        await page.evaluate(() => {
          const w = window as unknown as { __n: number; __o?: MutationObserver; __f: Element | null; __y: number };
          w.__n = 0; w.__f = document.activeElement; w.__y = scrollY; w.__o?.disconnect();
          w.__o = new MutationObserver((m) => { w.__n += m.length; }); w.__o.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        });
        const url = page.url();
        pressing = true;
        const why = await el.click({ timeout: 4000 }).then(() => null, (e: unknown) => String(e).split('\n').filter((l) => /intercepts|not visible|not enabled|outside|detached|Timeout/.test(l)).slice(0, 3).join(' '));
        if (why !== null) { put(v, '1366', [{ kind: 'button can’t be pressed', what: `"${name}": ${why}` }]); page.off('request', count); pressing = false; await open(); continue; }
        await page.waitForTimeout(500);
        await settle(page);
        pressing = false;
        page.off('request', count);
        const moved = page.url() !== url;
        const did = moved || popups > 0 || asked > 0 || await page.evaluate(() => { const w = window as unknown as { __n?: number; __f: Element | null; __y: number }; return w.__n === undefined || w.__n > 0 || Math.abs(scrollY - w.__y) > 5 || (document.activeElement !== w.__f && document.activeElement?.matches('input, select, textarea') === true); });
        if (!did) put(v, '1366', [{ kind: 'button does nothing', what: `"${name}"` }]);
        const tag = `after "${name.slice(0, 50)}"`;
        put(v, `1366 ${tag}`, heard.splice(0).filter((h) => !h.startsWith('HTTP 4') || !moved).map((what) => ({ kind: 'heard', what })));
        const isOpen = await page.locator('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]').filter({ visible: true }).count() > 0;
        if (did && (isOpen || !moved)) {
          put(v, `1366 ${tag}`, (await look(page)).filter((f) => f.kind !== 'alert shown' && f.kind !== 'error shown'));
          const said = await page.locator('[role="alert"]').filter({ visible: true }).allInnerTexts();
          put(v, `1366 ${tag}`, [...new Set(said)].filter((s) => s.trim() !== '').map((what) => ({ kind: 'said', what: what.replace(/\s+/g, ' ') })));
          if (isOpen) {
            put(v, `1366 ${tag}`, (await axe(page)));
            await page.setViewportSize({ width: 320, height: 640 });
            await page.waitForTimeout(250);
            put(v, `320 ${tag}`, await look(page));
            await page.setViewportSize({ width: 1366, height: 800 });
          }
        }
        if (did) await open();
      }
    } catch (e) { put(v, '', [{ kind: 'THE SWEEP BROKE HERE', what: String(e) }]); }
    await context.close();
  }
});

test('narrow', async ({ browser, baseURL, browserName }) => {
  test.skip(MODE !== 'narrow'); test.setTimeout(45 * 60_000);
  for (const role of ['sweep_least', 'technician', 'sales']) {
    const put = writer(browserName, `-${role}`);
    for (const v of plan) {
      if (OUTSIDE.includes(v.template)) continue;
      const { context, page, heard } = await fresh(browser, baseURL!, v, role, 1366);
      try {
        await page.goto(address(v)); await settle(page);
        const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ').trim();
        put(v, '1366', [{ kind: 'reads', what: text.slice(0, 400) }, ...heard.splice(0).map((what) => ({ kind: 'heard', what })), ...(await look(page)).filter((f) => /technical|loading|alert|error|empty|headings/.test(f.kind))]);
      } catch (e) { put(v, '', [{ kind: 'THE SWEEP BROKE HERE', what: String(e) }]); }
      await context.close();
    }
  }
});

// Every built-in role: the pages its menu offers must work, and every other page must say plainly that it isn't theirs.
const REFUSAL = /permission|you may not|your role|can’t (see|open)|don’t have|isn’t yours|not allowed|ask (your admin|someone)/i;
test('roles', async ({ browser, baseURL, browserName }) => {
  test.skip(MODE !== 'roles'); test.setTimeout(65 * 60_000);
  for (const role of Object.keys(people)) {
    const put = writer(browserName, `-${role}`);
    const has = (await sql('select permission from radcore.role_grants where role = $1', [role])).map((r) => String(r['permission']));
    const menu = new Set(NAV.flatMap((i) => i.pages).filter((p) => (p.perm === null || has.includes(p.perm)) && [p.also ?? []].flat().every((k) => has.includes(k))).map((p) => p.href));
    console.log('ROLE', role, has.length, 'keys', menu.size, 'pages in the menu');
    // One browser window per role: a page at a time, as a person goes through a menu.
    const { context, page, heard } = await fresh(browser, baseURL!, { template: '', path: '', note: '' }, role, 1366);
    for (const v of plan) {
      if (OUTSIDE.includes(v.template)) continue;
      const mine = menu.has(v.path), kind = mine ? 'IN MENU' : 'outside menu';
      try {
        await page.goto(address(v)); await settle(page);
        const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ').trim(), refused = REFUSAL.test(text);
        const out = [{ kind: `${kind} reads`, what: `${refused ? 'REFUSED ' : ''}${text.slice(0, 300)}` }];
        if (mine && refused) out.push({ kind: 'IN MENU but refused', what: text.slice(0, 300) });
        out.push(...heard.splice(0).map((what) => ({ kind: `${kind} heard`, what })));
        out.push(...(await look(page)).filter((f) => /technical|loading|alert|error|empty|headings/.test(f.kind)).map((f) => ({ kind: `${kind} ${f.kind}`, what: f.what })));
        put(v, '1366', out);
      } catch (e) { put(v, '', [{ kind: 'THE SWEEP BROKE HERE', what: String(e) }]); }
    }
    await context.close();
  }
});

/** The pages asked for by name, each opened at its width, light and dark. */
test('asked', async ({ browser, baseURL, browserName }) => {
  test.skip(!MODE.includes('asked')); test.setTimeout(40 * 60_000);
  const put = writer(browserName); let looks = 0;
  for (const v of plan) for (const width of [1280, 390, 360, 320]) {
    const { context, page, heard } = await fresh(browser, baseURL!, v, 'admin', width);
    try {
      await page.goto(address(v)); await settle(page);
      for (const dark of [false, true]) {
        await paint(page, dark); await page.waitForTimeout(250); const at = `${width}${dark ? ' dark' : ''}`, f = [...await look(page), ...await axe(page)]; put(v, at, f); looks += 1;
        if (browserName === 'chromium') await page.screenshot({ path: `${SHOTS}/asked${v.template.replace(/\W+/g, '-')}-${v.note.replace(/\W+/g, '-')}-${at.replace(' ', '-')}.png`, fullPage: true });
      }
      put(v, String(width), heard.filter((h) => !/Refused to apply a stylesheet|style-src/.test(h)).map((what) => ({ kind: 'heard', what })));
    } catch (e) { put(v, String(width), [{ kind: 'THE SWEEP BROKE HERE', what: String(e) }]); }
    await context.close();
  }
  console.log(`ASKED ${browserName}: ${plan.length} pages, ${looks} looks: ${plan.map((v) => `${v.template} ${v.note}`.trim()).join(', ')}`);
});

/** Is a fault there on a page opened at its width, or only after the window changed, and does it stay? */
test('fresh', async ({ browser, baseURL, browserName }) => {
  test.skip(!MODE.includes('fresh')); test.setTimeout(30 * 60_000);
  const put = writer(browserName), kept = async (v: Visit, page: Page, at: string) => {
    const f = (await look(page)).filter((x) => x.kind === 'words over words' || x.kind === 'scrolls inside'); put(v, at, f); await snap(page, v, at, f);
    console.log(`FRESH ${browserName} ${v.template} ${v.note} ${at}: ${f.length} ${JSON.stringify(f.slice(0, 3).map((x) => x.what))}`);
  };
  for (const v of plan) {
    for (const width of [768, 360, 320]) {
      const { context, page } = await fresh(browser, baseURL!, v, 'admin', width);
      await page.goto(address(v)); await settle(page); await kept(v, page, `${width} opened so`);
      if (v.template === '/sales/bookings/[id]' && width === 320) {
        const b = page.locator('main').getByRole('button', { name: /^Cancel/ }).first();
        if (await b.count() > 0) { await b.click(); await page.waitForTimeout(600); await kept(v, page, '320 cancel opened so'); } else console.log(`FRESH no cancel button: ${v.note}`);
      }
      await context.close();
    }
    const { context, page } = await fresh(browser, baseURL!, v, 'admin', 1366);
    await page.goto(address(v)); await settle(page);
    for (const width of [768, 320]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(250); await kept(v, page, `${width} resized`); await page.waitForTimeout(2000); await kept(v, page, `${width} resized, 2 s on`); }
    await context.close();
  }
});

/** Every dialog a page's buttons open (one menu deep): its buttons reachable and whole at 320 px, Escape shuts it, and the cursor goes back. */
test('dialogs', async ({ browser, baseURL, browserName }) => {
  test.skip(!MODE.includes('dialogs')); test.setTimeout(55 * 60_000);
  const put = writer(browserName), done = new Set<string>(), shut = '[role="dialog"], [role="alertdialog"]';
  const key = (s: string) => s.replace(/[\d₹,.:-]+|(?<=^(?:Review|Remove|Edit|Open|Mark|Change|Cancel|Discard|Stop|Delete|Rename|Approve|Reject|Withdraw)\b).*/g, '#');
  const pressable = 'main button:not(:disabled):not([type="submit"]), main summary';
  for (const v of plan) {
    const { context, page, heard } = await fresh(browser, baseURL!, v, 'admin', 1366);
    context.on('page', (p) => { if (p !== page) void p.close().catch(() => undefined); });
    page.on('dialog', (d) => { void (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => undefined); });
    const measure = async (from: string) => {
      const d = page.locator(shut).filter({ visible: true }).last();
      const title = (await d.locator('h1, h2, h3').first().textContent({ timeout: 1000 }).catch(() => '')) ?? '';
      const names = await d.locator('button, a.kit-button').filter({ visible: true }).evaluateAll((l) => l.map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim()));
      const faults: string[] = [];
      if (!(await d.evaluate((e) => e.contains(document.activeElement)))) faults.push('the cursor is not in it when it opens');
      for (const [w, h] of [[1366, 800], [320, 640], [320, 480]] as const) {
        await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(200);
        const bs = d.locator('button, a.kit-button').filter({ visible: true }), n = Math.min(await bs.count(), 30);
        for (let i = 0; i < n; i += 1) {
          const b = bs.nth(i); await b.evaluate((e) => e.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }));
          const bad = await b.evaluate((e) => {
            const r = e.getBoundingClientRect(), out: string[] = [], words = document.createRange(); words.selectNodeContents(e);
            const lines = new Set([...words.getClientRects()].filter((x) => x.width > 1).map((x) => Math.round(x.top / 6))).size;
            if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5) out.push(`off the screen (${[r.left, r.top, r.right, r.bottom].map(Math.round).join()})`);
            if (e.scrollWidth > e.clientWidth + 1) out.push(`its words are cut by ${e.scrollWidth - e.clientWidth}`);
            if (lines > 1 && e.closest('.kit-actions') !== null) out.push(`its words take ${lines} lines`);
            for (const [x, y] of [[0.5, 0.5], [0.1, 0.2], [0.9, 0.2], [0.1, 0.8], [0.9, 0.8]] as const) { const t = document.elementFromPoint(r.left + r.width * x, r.top + r.height * y); if (t !== null && !e.contains(t) && !t.contains(e)) { out.push(`covered by ${t.tagName.toLowerCase()}.${String(t.className).slice(0, 30)} "${(t.textContent ?? '').trim().slice(0, 30)}"`); break; } }
            return out;
          });
          if (bad.length > 0) faults.push(`${w}×${h} "${names[i]}": ${bad.join('; ')}`);
        }
        const all = h === 480 ? [] : await look(page); await snap(page, v, `${from} ${w}`, all); for (const f of all) if (!/alert shown|error shown|still loading|headings|text shortened|scrolls inside/.test(f.kind)) faults.push(`${w} ${f.kind}: ${f.what}`);
      }
      await page.setViewportSize({ width: 1366, height: 800 }); await page.waitForTimeout(150);
      await page.keyboard.press('Escape'); await page.waitForTimeout(500);
      if (await page.locator(shut).filter({ visible: true }).count() > 0) faults.push('Escape did not shut it');
      else { const at = await page.evaluate(() => { const e = document.activeElement; return e === null || e === document.body ? 'BODY' : `${e.tagName} ${(e.getAttribute('aria-label') ?? e.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)}`; }); if (at === 'BODY') faults.push('the cursor is lost when it shuts'); else if (!at.includes(from.split(' > ')[0]!.slice(0, 40))) faults.push(`the cursor goes to ${at}`); }
      console.log(`DIALOG ${browserName} ${v.template} "${from}" => ${JSON.stringify({ title: title.trim(), names, faults: [...new Set(faults)] })}`);
      put(v, from, [{ kind: 'dialog', what: `${title.trim()} [${names.join(' | ')}]` }, ...[...new Set(faults)].map((what) => ({ kind: 'dialog fault', what }))]);
    };
    try {
      const open = async () => { await page.goto(address(v)); await settle(page); };
      await open();
      const list = await page.locator(pressable).evaluateAll((l) => l.map((e, n) => ({ n, name: (e.getAttribute('aria-label') ?? e.textContent ?? '').replace(/\s+/g, ' ').trim(), on: (e as HTMLElement).checkVisibility({ visibilityProperty: true }) && !e.matches('[aria-disabled="true"], [aria-pressed="true"], [aria-selected="true"]') })));
      for (const { n, name, on } of list) {
        const k = `${v.template}|${key(name)}`; if (!on || done.has(k)) continue; done.add(k);
        const el = page.locator(pressable).nth(n), now = async () => ((await el.getAttribute('aria-label', { timeout: 1500 }).catch(() => null)) ?? (await el.textContent({ timeout: 1500 }).catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
        if (await now() !== name) { await open(); if (await now() !== name) continue; }
        const dirty = async () => { const s = page.locator(shut).filter({ visible: true }); return s.first().waitFor({ timeout: 700 }).then(() => true, () => false); };
        await page.evaluate(() => { const w = window as unknown as { __n: number; __o?: MutationObserver }; w.__n = 0; w.__o?.disconnect(); w.__o = new MutationObserver((m) => { w.__n += m.length; }); w.__o.observe(document.body, { subtree: true, childList: true }); });
        if (!(await el.click({ timeout: 3000 }).then(() => true, () => false))) { await open(); continue; }
        if (await dirty()) { await settle(page); await measure(name); await open(); continue; }
        const items = await page.locator('[role="menuitem"]').filter({ visible: true }).allInnerTexts();
        for (const it of items) { const kk = `${k}>${key(it)}`; if (done.has(kk)) continue; done.add(kk); await open(); await el.click({ timeout: 3000 }).catch(() => undefined); await page.getByRole('menuitem', { name: it.trim(), exact: true }).first().click({ timeout: 3000 }).catch(() => undefined); if (await dirty()) { await settle(page); await measure(`${name} > ${it.trim()}`); } }
        if (items.length > 0 || await page.evaluate(() => (window as unknown as { __n?: number }).__n !== 0).catch(() => true)) await open();
      }
    } catch (e) { put(v, '', [{ kind: 'THE SWEEP BROKE HERE', what: String(e) }]); console.log('BROKE', v.template, String(e).slice(0, 300)); }
    heard.length = 0; await context.close();
  }
});

/** Document numbers on one line, on every page that lists entries, at the narrow widths. */
test('numbers', async ({ browser, baseURL, browserName }) => {
  test.skip(!MODE.includes('dialogs') || SHARD !== 1); test.setTimeout(20 * 60_000);
  const all = (await visits()).all.filter((v) => /^\/accounts\//.test(v.template) || v.template === '/hr/statutory'), broken: string[] = [];
  for (const v of all) {
    const { context, page } = await fresh(browser, baseURL!, v, 'admin', 320);
    await page.goto(address(v)); await settle(page);
    for (const w of [320, 360, 768, 1366]) {
      await page.setViewportSize({ width: w, height: 800 }); await page.waitForTimeout(200);
      const r = await page.evaluate(() => { let seen = 0; const bad: string[] = [], dates: string[] = []; const walk = document.createTreeWalker(document.querySelector('main') ?? document.body, NodeFilter.SHOW_ELEMENT);
        for (let n = walk.nextNode() as HTMLElement | null; n !== null; n = walk.nextNode() as HTMLElement | null) { if (!n.matches('td, td a') || !n.checkVisibility() || (n.matches('td') && n.querySelector('a, .purchase-register-under') !== null)) continue; const t = (n.textContent ?? '').trim(); const rects: DOMRect[] = [], texts = document.createTreeWalker(n, NodeFilter.SHOW_TEXT); while (texts.nextNode()) { const g = document.createRange(); g.selectNodeContents(texts.currentNode); rects.push(...g.getClientRects()); } if (/\b\d{4}-\d\d-\d\d\b/.test(t)) dates.push(t); if (!/^[A-Z]{1,6}[/-]?[\w/-]*\d$/.test(t) || !/[/-]/.test(t)) continue; seen += 1; if (new Set(rects.filter((x) => x.width > 1).map((x) => Math.round(x.top / 6))).size > 1) bad.push(t); }
        return { seen, bad: [...new Set(bad)], dates: [...new Set(dates)], over: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
      if (r.seen > 0 || r.dates.length > 0) console.log(`NUMBERS ${browserName} ${v.template} ${w} => ${JSON.stringify(r)}`);
      if (r.bad.length > 0 || r.dates.length > 0 || r.over > 0) broken.push(`${v.template} ${w}: ${JSON.stringify(r)}`);
    }
    await context.close();
  }
  if (broken.length > 0) throw new Error(`numbers, dates or width:\n${broken.join('\n')}`);
});

/** Every line table that turns into cards (RAD-277, #910): nothing to swipe to, nothing lost, each number under its name. */
test('lines', async ({ browser, baseURL, browserName }) => {
  test.skip(!MODE.includes('lines')); test.setTimeout(45 * 60_000);
  const broken: string[] = [], none: string[] = [];
  for (const v of plan.filter((x) => /\[id\]$/.test(x.template) && /^\/(sales|purchases|stock|accounts\/expenses)\//.test(x.template))) {
    const { context, page, heard } = await fresh(browser, baseURL!, v, 'admin', 1366); const at = `${v.template} ${v.note}`.trim();
    try {
      await page.goto(address(v)); await settle(page);
      let wide: string[][] | null = null;
      for (const w of [1366, 1024, 768, 360, 320]) {
        await page.setViewportSize({ width: w, height: 800 }); await page.waitForTimeout(250);
        const r = await page.evaluate(() => { const out: string[] = [], rows: string[][] = [], sizes: string[] = [];
          const over = document.documentElement.scrollWidth - document.documentElement.clientWidth; if (over > 0) out.push(`page scrolls sideways by ${over}`);
          for (const t of document.querySelectorAll<HTMLElement>('#main .kit-table-stack')) { if (!t.checkVisibility()) continue;
            const what = t.querySelector('caption')?.textContent ?? '?', box = t.getBoundingClientRect(), s = t.querySelector<HTMLElement>('.kit-table-scroll')!, one = t.querySelector<HTMLElement>('tbody > tr > *'); if (one === null) continue;
            const cards = getComputedStyle(t.querySelector('tbody > tr')!).display === 'block'; sizes.push(`${what}: ${Math.round(box.width)} ${cards ? 'cards' : 'table'}`);
            // Above a tablet's width cards are right only when the columns need more than the room (table.tsx).
            let fits = false; if (cards && t.clientWidth > 768) { const table = s.querySelector('table')!, room = table.offsetWidth; t.classList.remove('kit-table-carded'); t.classList.add('kit-table-measuring'); fits = table.offsetWidth <= room; t.classList.remove('kit-table-measuring'); t.classList.add('kit-table-carded'); }
            if (cards ? fits : t.clientWidth <= 768) out.push(`${what}: ${cards ? 'cards' : 'a table'} at ${t.clientWidth} px of its own`);
            if (s.scrollWidth > s.clientWidth + 1) out.push(`${what}: swiped to, ${s.scrollWidth} in ${s.clientWidth}`);
            for (const tr of t.querySelectorAll('tbody > tr, tfoot > tr')) { const cells = [...tr.children] as HTMLElement[]; rows.push(cells.map((c) => (c.textContent ?? '').trim()).filter((x) => x !== ''));
              for (const c of cells) { const text = (c.textContent ?? '').trim(); if (text === '' || !c.checkVisibility()) { if (text !== '' && !c.hasAttribute('data-zero')) out.push(`${what}: "${text}" is hidden`); continue; }
                const g = document.createRange(); g.selectNodeContents(c); const q = g.getBoundingClientRect(), lines = new Set([...g.getClientRects()].filter((x) => x.width > 1).map((x) => Math.round(x.top / 8))).size;
                if (q.left < box.left - 1 || q.right > box.right + 1) out.push(`${what}: "${text.slice(0, 40)}" sticks out`);
                if (/^-?₹?[\d,.]+%?$/.test(text) && lines > 1) out.push(`${what}: "${text}" is broken over ${lines} lines`);
                if (cards && c.matches('tbody *') && !c.hasAttribute('data-label') && c.querySelector('button, a, input') === null) out.push(`${what}: "${text.slice(0, 40)}" has no name beside it`);
                if (cards && c.hasAttribute('data-label') && getComputedStyle(c, '::before').content !== 'none') { const m = document.createElement('canvas').getContext('2d')!; const b = getComputedStyle(c, '::before'); m.font = `${b.fontWeight} ${b.fontSize} ${b.fontFamily}`; const label = c.dataset['label'] ?? '', longest = Math.max(...label.split(' ').map((x) => m.measureText(x).width)); if (q.left - c.getBoundingClientRect().left < longest - 2) out.push(`${what}: "${text.slice(0, 40)}" runs into its name "${label}"`); }
              } } }
          return { out: [...new Set(out)], rows, sizes }; });
        if (r.sizes.length === 0) { none.push(`${at} ${w}`); break; }
        if (w === 1366) console.log(`LINES ${browserName} ${at} => ${JSON.stringify(r.rows).slice(0, 700)}`);
        console.log(`LINES ${browserName} ${at} ${w} => ${JSON.stringify(r.sizes)}${r.out.length > 0 ? ` FAULTS ${JSON.stringify(r.out)}` : ''}`);
        wide ??= r.rows; if (JSON.stringify(wide) !== JSON.stringify(r.rows)) broken.push(`${at} ${w}: the lines read differently`);
        broken.push(...r.out.map((x) => `${at} ${w}: ${x}`));
        if (w === 320 || w === 768) broken.push(...(await axe(page)).map((x) => `${at} ${w}: ${x.kind} ${x.what.slice(0, 200)}`));
        broken.push(...heard.splice(0).filter((h) => !/Refused to apply a stylesheet|style-src/.test(h)).map((h) => `${at} ${w}: ${h}`));
      }
    } catch (e) { broken.push(`${at}: THE CHECK BROKE: ${String(e).slice(0, 300)}`); }
    await context.close();
  }
  console.log(`NO LINE TABLE ${browserName} => ${JSON.stringify(none)}`);
  if (broken.length > 0) throw new Error(`line tables:\n${broken.join('\n')}`);
});
