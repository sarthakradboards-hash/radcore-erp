'use client';
// A party's history (RAD-243, RAD-248): what they owe with a link to their statement, and their documents, jobs and
// payments in tabs, the purchase ones only for a party bought from. Each shows only to someone holding its key, and only the open tab's list is read. No foot totals and no counts:
// at own scope these are the person's own documents, which may not be the customer's whole history.
import { getPartyStatement, listPaymentsContract } from '@radcore/lib-accounts/contract';
import { formatDate, formatMoment, formatMoney, indiaDate } from '@radcore/lib-common';
import { listGoodsReceipts, listPurchaseBills, listPurchaseOrders, listSupplierReturns } from '@radcore/lib-purchasing/contract';
import { listBookings, listCreditNotes, listDeliveries, listDeliveryReturns, listInvoices, listOrders, listQuotes } from '@radcore/lib-sales/contract';
import { listJobRegister } from '@radcore/lib-service/contract';
import Link from 'next/link';
import { Tabs } from 'radix-ui';
import { useId, useRef } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { ApiError } from '../../../../../lib/api-client.ts';
import { useApiList, useApiQuery } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { PaymentBadge } from '../../../payment-status.tsx';
import { billNumberText, billStatusName } from '../../../purchases/bills/bill-shared.tsx';
import { receiptNumber, type ReceiptRow } from '../../../purchases/receipts/shared.tsx';
import { numberText as purchaseNumberText, showCost, statusName } from '../../../purchases/shared.tsx';
import type { BookingRow } from '../../../sales/bookings/shared.ts';
import type { CreditRow } from '../../../sales/credit-notes/shared.tsx';
import type { DeliveryRow, ReturnRow } from '../../../sales/deliveries/shared.tsx';
import { listTotal } from '../../../sales/invoices/list-total.tsx';
import type { InvoiceRow } from '../../../sales/invoices/shared.ts';
import { numberText, type OrderRow, type QuoteRow } from '../../../sales/shared.tsx';
import { orderStatus, quoteStatus } from '../../../sales/status-columns.tsx';

type PaymentRow = z.output<typeof listPaymentsContract.output>['items'][number];
type JobRow = z.output<typeof listJobRegister.output>['items'][number];
type PurchaseOrderRow = z.output<typeof listPurchaseOrders.output>['items'][number];
type BillRow = z.output<typeof listPurchaseBills.output>['items'][number];
type SupplierReturnRow = z.output<typeof listSupplierReturns.output>['items'][number];

/** The statement is the customer's side only, so a party bought from also gets the way to what we owe them (D-047). */
export function PartyBalance({ partyId, bought }: { partyId: string; bought: boolean }) {
  const { permissions } = useMe();
  const owedTo = bought && permissions.includes('reports:read')
    ? <p><Link href={`/accounts/to-pay/${partyId}`}>{t('admin.parties.weOwe')}</Link></p> : null;
  const mayRead = permissions.includes('receivables:read');
  const today = indiaDate(new Date());
  const q = useApiQuery(getPartyStatement, { id: partyId, from: today, to: today }, { enabled: mayRead });
  const box = useRef<HTMLDivElement>(null);
  // not_found: at own scope, a party this person doesn't manage. Nothing to say about them.
  if (!mayRead || (q.error instanceof ApiError && q.error.code === 'not_found')) return owedTo;
  const owed = q.data?.toCollect;
  const inCredit = owed?.outstanding.startsWith('-') === true; // an advance or credit: money of theirs with us
  return (
    <>
    {/* Stays through a failed read and its retry, so focus has somewhere to go when "Try again" leaves. */}
    <div ref={box} role="group" aria-label={t('admin.parties.balance')} tabIndex={-1}>
      {q.error !== null ? <Missing level={2} back={null} text={t('admin.parties.balance.failed')} error={q.error} retry={() => { box.current?.focus(); q.refetch(); }} />
        : owed === undefined ? <p>{t('loading')}</p> : (
          <>
            <dl className="admin-facts">
              <dt>{t(inCredit ? 'admin.parties.inCredit' : 'admin.parties.owesUs')}</dt>
              <dd>{formatMoney(inCredit ? owed.outstanding.slice(1) : owed.outstanding)}</dd>
              {/* "Of it" would read as part of a credit. */}
              <dt>{t(inCredit ? 'admin.parties.overdue' : 'books.collect.st.overdue')}</dt><dd>{formatMoney(owed.overdue)}</dd>
            </dl>
            <p><Link href={`/accounts/collect/${partyId}`}>{t('admin.parties.statement')}</Link></p>
          </>
        )}
    </div>
    {owedTo}
    </>
  );
}

const numberLink = <T extends { id: string; number: string | null }>(path: string): Column<T> =>
  ({ id: 'number', header: t('sales.number'), cell: (r) => <Link href={`${path}/${r.id}`}>{numberText(r.number)}</Link> });
const date = <T extends { businessDate: string }>(): Column<T> => ({ id: 'date', header: t('sales.date'), cell: (r) => formatDate(r.businessDate) });

const quoteColumns: Column<QuoteRow>[] = [
  numberLink('/sales/quotes'), date(),
  { id: 'total', header: t('sales.col.total'), numeric: true, cell: (r) => (r.total === null ? '' : formatMoney(r.total)) },
  quoteStatus,
];
const orderColumns: Column<OrderRow>[] = [
  numberLink('/sales/orders'), date(),
  { id: 'total', header: t('sales.col.total'), numeric: true, cell: (r) => (r.total === null ? '' : formatMoney(r.total)) },
  orderStatus,
];
const deliveryColumns: Column<DeliveryRow>[] = [
  numberLink('/sales/deliveries'), date(),
  { id: 'status', header: t('sales.status'), cell: (r) => t(`sales.delivery.status.${r.status}`) },
];
const invoiceColumns: Column<InvoiceRow>[] = [
  numberLink('/sales/invoices'), date(),
  { id: 'total', header: t('sales.invoice.col.total'), numeric: true, cell: listTotal },
  { id: 'status', header: t('sales.status'), cell: (r) => t(`sales.invoice.status.${r.status}`) },
  { id: 'payment', header: t('books.pay.paid.label'), cell: (r) => (r.paymentStatus === null ? '' : <PaymentBadge status={r.paymentStatus} />) },
];
const paymentColumns: Column<PaymentRow>[] = [
  { id: 'number', header: t('books.pay.list.col.number'), cell: (p) => <Link href={`/accounts/payments/${p.id}`}>{p.number ?? t(p.awaitingApproval ? 'books.pay.list.waiting' : 'books.pay.list.refused')}</Link> },
  date(),
  { id: 'kind', header: t('books.pay.list.col.kind'), cell: (p) => t(`books.pay.kind.short.${p.kind}`) },
  { id: 'amount', header: t('books.pay.list.col.amount'), numeric: true, cell: (p) => formatMoney(p.amount) },
  { id: 'status', header: t('books.pay.list.col.status'), cell: (p) => t(`books.pay.status.${p.status}`) },
];

const returnColumns: Column<ReturnRow>[] = [
  numberLink('/sales/delivery-returns'), date(),
  { id: 'status', header: t('sales.status'), cell: (r) => t(`sales.return.status.${r.status}`) },
];
const creditColumns: Column<CreditRow>[] = [
  numberLink('/sales/credit-notes'), date(),
  { id: 'kind', header: t('sales.credit.col.kind'), cell: (r) => t(`sales.credit.kind.${r.kind}`) },
  { id: 'total', header: t('sales.credit.col.total'), numeric: true, cell: (r) => formatMoney(r.total) },
  { id: 'status', header: t('sales.status'), cell: (r) => t(`sales.credit.status.${r.status}`) },
];
const bookingColumns: Column<BookingRow>[] = [
  numberLink('/sales/bookings'),
  { id: 'model', header: t('sales.booking.col.model'), cell: (r) => `${r.name} (${r.sku})` },
  { id: 'unit', header: t('sales.booking.col.unit'), cell: (r) => r.serialNo },
  date(),
  { id: 'status', header: t('sales.status'), cell: (r) => t(`sales.booking.status.${r.status}`) },
];
const jobColumns: Column<JobRow>[] = [
  { id: 'number', header: t('jobs.queue.col.number'), cell: (j) => <Link href={`/workshop/jobs/${j.id}`}>{j.number ?? '—'}</Link> },
  { id: 'status', header: t('jobs.queue.col.status'), cell: (j) => t(`jobs.status.${j.status}` as MessageKey) },
  { id: 'model', header: t('jobs.queue.col.model'), cell: (j) => j.model },
  { id: 'received', header: t('jobs.queue.col.received'), cell: (j) => formatMoment(j.receivedAt) },
];
const purchaseOrderColumns: Column<PurchaseOrderRow>[] = [
  { id: 'number', header: t('purchases.col.number'), cell: (o) => <Link href={`/purchases/orders/${o.id}`}>{purchaseNumberText(o.number)}</Link> },
  date(),
  { id: 'total', header: t('purchases.col.total'), numeric: true, cell: (o) => (o.total === null ? t('purchases.col.total.draft') : showCost(o.total)) },
  { id: 'status', header: t('purchases.col.status'), cell: (o) => (o.awaitingApproval ? t('purchases.status.awaiting') : statusName(o.status)) },
];
const receiptColumns: Column<ReceiptRow>[] = [
  { id: 'number', header: t('inward.col.number'), cell: (r) => <Link href={`/purchases/receipts/${r.id}`}>{receiptNumber(r.number)}</Link> },
  date(),
  { id: 'value', header: t('inward.col.value'), numeric: true, cell: (r) => showCost(r.value) },
  { id: 'status', header: t('inward.col.status'), cell: (r) => t(`inward.status.${r.status}`) },
];
const billColumns: Column<BillRow>[] = [
  { id: 'number', header: t('purchases.bill.col.number'), cell: (r) => <Link href={`/purchases/bills/${r.id}`}>{billNumberText(r.number)}</Link> },
  { id: 'invoice', header: t('purchases.bill.supplierInvoice'), cell: (r) => `${r.supplierInvoiceNumber}, ${formatDate(r.supplierInvoiceDate)}` },
  date(),
  { id: 'status', header: t('purchases.col.status'), cell: (r) => (r.awaitingApproval ? t('purchases.bill.awaitingShort') : billStatusName(r.status)) },
  { id: 'payment', header: t('books.pay.paid.label'), cell: (r) => (r.paymentStatus === null ? '' : <PaymentBadge status={r.paymentStatus} />) },
  { id: 'total', header: t('purchases.col.total'), numeric: true, cell: (r) => (r.total === null ? t('purchases.bill.totalPending') : showCost(r.total)) },
];
const supplierReturnColumns: Column<SupplierReturnRow>[] = [
  { id: 'number', header: t('purchases.col.number'), cell: (r) => <Link href={`/purchases/returns/${r.id}`}>{r.number ?? t('purchases.bill.status.draft')}</Link> },
  date(),
  { id: 'status', header: t('purchases.col.status'), cell: (r) => t(`purchases.bill.status.${r.status}`) },
  { id: 'total', header: t('purchases.return.debitTotal'), numeric: true, cell: (r) => showCost(r.debitTotal) },
];

// Each tab's table has a caption of its own: saved favourites are kept under it, apart from the main list's.
// A merged record's tables name it (`also`), so no two on the page share a name (D-073). Saved views stay under the
// plain name: a party's name isn't kept in the browser.
const captionOf = (list: MessageKey, also: string | undefined) => {
  const plain = t('admin.parties.history.table', { list: t(list) });
  return { caption: also === undefined ? plain : t('admin.parties.history.tableAlso', { list: t(list), name: also }), savedAs: plain };
};
type Of = { partyId: string; also?: string | undefined };

// One component per list, so a list is read only while its tab is the open one (Radix leaves the others unmounted).
function Quotes({ partyId, also }: Of) {
  const list = useApiList(listQuotes, { filter: { partyId } });
  return <DataTable {...captionOf('sales.quotes.title', also)} columns={quoteColumns} rowKey={(r) => r.id} list={list} empty={t('sales.quotes.empty')} />;
}
function Orders({ partyId, also }: Of) {
  const list = useApiList(listOrders, { filter: { partyId } });
  return <DataTable {...captionOf('sales.orders.title', also)} columns={orderColumns} rowKey={(r) => r.id} list={list} empty={t('sales.orders.empty')} />;
}
function Deliveries({ partyId, also }: Of) {
  const list = useApiList(listDeliveries, { filter: { partyId } });
  return <DataTable {...captionOf('sales.deliveries.title', also)} columns={deliveryColumns} rowKey={(r) => r.id} list={list} empty={t('sales.deliveries.empty')} />;
}
function Returns({ partyId, also }: Of) {
  const list = useApiList(listDeliveryReturns, { filter: { partyId } });
  return <DataTable {...captionOf('sales.returns.title', also)} columns={returnColumns} rowKey={(r) => r.id} list={list} empty={t('sales.returns.empty')} />;
}
function Invoices({ partyId, also }: Of) {
  const list = useApiList(listInvoices, { filter: { partyId } });
  return <DataTable {...captionOf('sales.invoices.title', also)} columns={invoiceColumns} rowKey={(r) => r.id} list={list} empty={t('sales.invoices.empty')} />;
}
function CreditNotes({ partyId, also }: Of) {
  const list = useApiList(listCreditNotes, { filter: { partyId } });
  return <DataTable {...captionOf('sales.credits.title', also)} columns={creditColumns} rowKey={(r) => r.id} list={list} empty={t('sales.credits.empty')} />;
}
function Bookings({ partyId, also }: Of) {
  const list = useApiList(listBookings, { filter: { partyId } });
  return <DataTable {...captionOf('sales.bookings.title', also)} columns={bookingColumns} rowKey={(r) => r.id} list={list} empty={t('sales.bookings.empty')} />;
}
function Jobs({ partyId, also }: Of) {
  const list = useApiList(listJobRegister, { filter: { partyId } });
  return <DataTable {...captionOf('jobs.register.title', also)} columns={jobColumns} rowKey={(r) => r.id} list={list} empty={t('admin.parties.history.noJobs')} />;
}
function Payments({ partyId, also }: Of) {
  const list = useApiList(listPaymentsContract, { filter: { partyId } });
  return <DataTable {...captionOf('books.pay.list.title', also)} columns={paymentColumns} rowKey={(r) => r.id} list={list} empty={t('books.pay.list.empty')} />;
}
function PurchaseOrders({ partyId, also }: Of) {
  const list = useApiList(listPurchaseOrders, { filter: { supplierId: partyId } });
  return <DataTable {...captionOf('purchases.orders.title', also)} columns={purchaseOrderColumns} rowKey={(r) => r.id} list={list} empty={t('purchases.orders.empty')} />;
}
function Receipts({ partyId, also }: Of) {
  const list = useApiList(listGoodsReceipts, { filter: { supplierId: partyId } });
  return <DataTable {...captionOf('inward.title', also)} columns={receiptColumns} rowKey={(r) => r.id} list={list} empty={t('inward.empty')} />;
}
function Bills({ partyId, also }: Of) {
  const list = useApiList(listPurchaseBills, { filter: { supplierId: partyId } });
  return <DataTable {...captionOf('purchases.bills.title', also)} columns={billColumns} rowKey={(r) => r.id} list={list} empty={t('purchases.bills.empty')} />;
}
function SupplierReturns({ partyId, also }: Of) {
  const list = useApiList(listSupplierReturns, { filter: { supplierId: partyId } });
  return <DataTable {...captionOf('purchases.returns.title', also)} columns={supplierReturnColumns} rowKey={(r) => r.id} list={list} empty={t('purchases.returns.empty')} />;
}

const TABS = [
  { key: 'quotes', perm: 'sales:read', label: 'sales.quotes.title', List: Quotes },
  { key: 'orders', perm: 'sales:read', label: 'sales.orders.title', List: Orders },
  { key: 'deliveries', perm: 'sales:read', label: 'sales.deliveries.title', List: Deliveries },
  { key: 'returns', perm: 'sales:read', label: 'sales.returns.title', List: Returns },
  { key: 'invoices', perm: 'sales:read', label: 'sales.invoices.title', List: Invoices },
  { key: 'creditNotes', perm: 'sales:read', label: 'sales.credits.title', List: CreditNotes },
  { key: 'bookings', perm: 'bookings:read', label: 'sales.bookings.title', List: Bookings },
  { key: 'jobs', perm: 'jobs:read', label: 'jobs.register.title', List: Jobs },
  { key: 'payments', perm: 'payments:read', label: 'books.pay.list.title', List: Payments },
  { key: 'purchaseOrders', perm: 'purchasing:read', label: 'purchases.orders.title', List: PurchaseOrders, bought: true },
  { key: 'receipts', perm: 'purchasing:read', label: 'inward.title', List: Receipts, bought: true },
  { key: 'bills', perm: 'purchasing:read', label: 'purchases.bills.title', List: Bills, bought: true },
  { key: 'supplierReturns', perm: 'purchasing:read', label: 'purchases.returns.title', List: SupplierReturns, bought: true },
] as const;

/** `bought`: the party is one bought from, so it has a purchase history too. */
export function PartyHistory({ partyId, bought, also }: Of & { bought: boolean }) {
  const { permissions } = useMe();
  const headingId = useId();
  const tabs = TABS.filter((tab) => permissions.includes(tab.perm) && (bought || !('bought' in tab)));
  if (tabs[0] === undefined) return null;
  return (
    <section aria-labelledby={headingId}>
      {/* A merged record's history is named in sight (D-073). */}
      <h2 id={headingId} className={also === undefined ? 'visually-hidden' : undefined}>{also === undefined ? t('admin.parties.history') : t('admin.parties.also', { name: also })}</h2>
      <Tabs.Root defaultValue={tabs[0].key} className="admin-tabs">
        <Tabs.List aria-labelledby={headingId} className="record-tabs" onFocus={(e) => e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })}>
          {tabs.map((tab) => <Tabs.Trigger key={tab.key} value={tab.key}>{t(tab.label)}</Tabs.Trigger>)}
        </Tabs.List>
        {tabs.map(({ key, List }) => <Tabs.Content key={key} value={key}><List partyId={partyId} also={also} /></Tabs.Content>)}
      </Tabs.Root>
    </section>
  );
}
