'use client';
// A party's history (RAD-243): what they owe with a link to their statement, and their sales documents and payments in
// tabs. Each shows only to someone holding its key, and only the open tab's list is read. No foot totals and no counts:
// at own scope these are the person's own documents, which may not be the customer's whole history.
import { getPartyStatement, listPaymentsContract } from '@radcore/lib-accounts/contract';
import { formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { listDeliveries, listInvoices, listOrders, listQuotes } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { Tabs } from 'radix-ui';
import { useId } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { ApiError } from '../../../../../lib/api-client.ts';
import { useApiList, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { PaymentBadge } from '../../../payment-status.tsx';
import type { DeliveryRow } from '../../../sales/deliveries/shared.tsx';
import type { InvoiceRow } from '../../../sales/invoices/shared.ts';
import { numberText, type OrderRow, type QuoteRow } from '../../../sales/shared.tsx';

type PaymentRow = z.output<typeof listPaymentsContract.output>['items'][number];

export function PartyBalance({ partyId }: { partyId: string }) {
  const mayRead = useMe().permissions.includes('receivables:read');
  const today = indiaDate(new Date());
  const q = useApiQuery(getPartyStatement, { id: partyId, from: today, to: today }, { enabled: mayRead });
  // not_found: at own scope, a party this person doesn't manage. Nothing to say about them.
  if (!mayRead || (q.error instanceof ApiError && q.error.code === 'not_found')) return null;
  if (q.error !== null) return <Missing back={null} text={t('admin.parties.balance.failed')} retry={q.refetch} />;
  if (q.data === undefined) return <p>{t('loading')}</p>;
  const { outstanding, overdue } = q.data.toCollect;
  const inCredit = outstanding.startsWith('-'); // an advance or credit: money of theirs with us
  return (
    <>
      <dl className="admin-facts" aria-label={t('admin.parties.balance')}>
        <dt>{t(inCredit ? 'admin.parties.inCredit' : 'admin.parties.owesUs')}</dt><dd>{formatMoney(inCredit ? outstanding.slice(1) : outstanding)}</dd>
        <dt>{t('books.collect.st.overdue')}</dt><dd>{formatMoney(overdue)}</dd>
      </dl>
      <p><Link href={`/accounts/collect/${partyId}`}>{t('admin.parties.statement')}</Link></p>
    </>
  );
}

const numberLink = <T extends { id: string; number: string | null }>(path: string): Column<T> =>
  ({ id: 'number', header: t('sales.number'), cell: (r) => <Link href={`${path}/${r.id}`}>{numberText(r.number)}</Link> });
const date = <T extends { businessDate: string }>(): Column<T> => ({ id: 'date', header: t('sales.date'), cell: (r) => formatDate(r.businessDate) });

const quoteColumns: Column<QuoteRow>[] = [
  numberLink('/sales/quotes'), date(),
  { id: 'total', header: t('sales.col.total'), numeric: true, cell: (r) => (r.total === null ? '' : formatMoney(r.total)) },
  { id: 'status', header: t('sales.status'), cell: (r) => t(`sales.quote.status.${r.status}`) },
];
const orderColumns: Column<OrderRow>[] = [
  numberLink('/sales/orders'), date(),
  { id: 'total', header: t('sales.col.total'), numeric: true, cell: (r) => (r.total === null ? '' : formatMoney(r.total)) },
  { id: 'status', header: t('sales.status'), cell: (r) => t(`sales.order.status.${r.status}`) },
];
const deliveryColumns: Column<DeliveryRow>[] = [
  numberLink('/sales/deliveries'), date(),
  { id: 'status', header: t('sales.status'), cell: (r) => t(`sales.delivery.status.${r.status}`) },
];
const invoiceColumns: Column<InvoiceRow>[] = [
  numberLink('/sales/invoices'), date(),
  { id: 'total', header: t('sales.invoice.col.total'), numeric: true, cell: (r) => formatMoney(r.total) },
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

// One component per list, so a list is read only while its tab is the open one (Radix leaves the others unmounted).
function Quotes({ partyId }: { partyId: string }) {
  const list = useApiList(listQuotes, { filter: { partyId } });
  return <DataTable caption={t('sales.quotes.title')} columns={quoteColumns} rowKey={(r) => r.id} list={list} empty={t('sales.quotes.empty')} />;
}
function Orders({ partyId }: { partyId: string }) {
  const list = useApiList(listOrders, { filter: { partyId } });
  return <DataTable caption={t('sales.orders.title')} columns={orderColumns} rowKey={(r) => r.id} list={list} empty={t('sales.orders.empty')} />;
}
function Deliveries({ partyId }: { partyId: string }) {
  const list = useApiList(listDeliveries, { filter: { partyId } });
  return <DataTable caption={t('sales.deliveries.title')} columns={deliveryColumns} rowKey={(r) => r.id} list={list} empty={t('sales.deliveries.empty')} />;
}
function Invoices({ partyId }: { partyId: string }) {
  const list = useApiList(listInvoices, { filter: { partyId } });
  return <DataTable caption={t('sales.invoices.title')} columns={invoiceColumns} rowKey={(r) => r.id} list={list} empty={t('sales.invoices.empty')} />;
}
function Payments({ partyId }: { partyId: string }) {
  const list = useApiList(listPaymentsContract, { filter: { partyId } });
  return <DataTable caption={t('books.pay.list.title')} columns={paymentColumns} rowKey={(r) => r.id} list={list} empty={t('books.pay.list.empty')} />;
}

const TABS = [
  { key: 'quotes', perm: 'sales:read', label: 'sales.quotes.title', List: Quotes },
  { key: 'orders', perm: 'sales:read', label: 'sales.orders.title', List: Orders },
  { key: 'deliveries', perm: 'sales:read', label: 'sales.deliveries.title', List: Deliveries },
  { key: 'invoices', perm: 'sales:read', label: 'sales.invoices.title', List: Invoices },
  { key: 'payments', perm: 'payments:read', label: 'books.pay.list.title', List: Payments },
] as const;

export function PartyHistory({ partyId }: { partyId: string }) {
  const { permissions } = useMe();
  const headingId = useId();
  const tabs = TABS.filter((tab) => permissions.includes(tab.perm));
  if (tabs[0] === undefined) return null;
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId}>{t('admin.parties.history')}</h2>
      <Tabs.Root defaultValue={tabs[0].key} className="admin-tabs">
        <Tabs.List aria-labelledby={headingId} className="record-tabs">
          {tabs.map((tab) => <Tabs.Trigger key={tab.key} value={tab.key}>{t(tab.label)}</Tabs.Trigger>)}
        </Tabs.List>
        {tabs.map(({ key, List }) => <Tabs.Content key={key} value={key}><List partyId={partyId} /></Tabs.Content>)}
      </Tabs.Root>
    </section>
  );
}
