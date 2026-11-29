'use client';
// GST paid into the portal's cash ledger (RAD-169 on RAD-164's routes, ADR-010 §8): every challan recorded, newest first
// (payments:read), and recording one. Every figure on the list is the server's.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { listGstPayments, listMoneyAccounts } from '@radcore/lib-accounts/contract';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { PaymentForm } from './payment-form.tsx';
import { HEADS, type GstPayment } from './payment-values.ts';

export default function GstPaymentsPage() {
  const { permissions } = useMe();
  const mayRead = permissions.includes('payments:read');
  const mayAccounts = permissions.includes('money_accounts:read');
  const mayPay = permissions.includes('payments:write') && mayAccounts;
  const money = useApiQuery(listMoneyAccounts, {}, { enabled: mayRead && mayAccounts });
  const list = useApiList(listGstPayments, { filter: {} }, { enabled: mayRead });
  const columns: Column<GstPayment>[] = [
    { id: 'number', header: t('gst.pay.col.number'), cell: (p) => p.number },
    { id: 'date', header: t('gst.pay.col.date'), cell: (p) => formatDate(p.businessDate) },
    { id: 'cpin', header: t('gst.pay.cpin'), cell: (p) => p.cpin },
    { id: 'cin', header: t('gst.pay.cin'), cell: (p) => p.cin },
    // The list names the account only by its id; the names need money_accounts:read.
    ...(mayAccounts ? [{ id: 'account', header: t('gst.pay.account'),
      cell: (p: GstPayment) => money.data?.items.find((a) => a.id === p.accountId)?.name ?? '' }] : []),
    ...HEADS.map((h): Column<GstPayment> => ({ id: h, header: t(`gst.r1.col.${h}`), numeric: true, cell: (p) => formatMoney(p[h]) })),
    { id: 'amount', header: t('gst.pay.col.amount'), numeric: true, cell: (p) => formatMoney(p.amount) },
  ];
  return (
    <>
      <h1>{t('gst.pay.title')}</h1>
      <p>{t('gst.pay.intro')}</p>
      {!mayRead ? <p>{t('gst.pay.cannot')}</p> : (
        <>
          {!mayPay ? null : money.error !== null ? <p role="alert" className="kit-form-alert">{t('gst.pay.noAccounts')}</p>
            : <PaymentForm banks={money.data?.items} />}
          <h2>{t('gst.pay.list')}</h2>
          <DataTable caption={t('gst.pay.list')} columns={columns} rowKey={(p) => p.id} list={list} empty={t('gst.pay.empty')} />
        </>
      )}
    </>
  );
}
