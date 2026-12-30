'use client';
// GST paid into the portal's cash ledger (RAD-169 on RAD-164's routes, ADR-010 §8): every challan recorded, newest first
// (payments:read), recording one, and cancelling one recorded wrongly. Every figure on the list is the server's.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { listGstPayments, listMoneyAccounts } from '@radcore/lib-accounts/contract';
import { useRef, useState } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { CancelDialog } from './cancel-dialog.tsx';
import { PaymentForm } from './payment-form.tsx';
import { HEADS, type GstPayment } from './payment-values.ts';

export default function GstPaymentsPage() {
  const { permissions } = useMe();
  const mayRead = permissions.includes('payments:read');
  const mayAccounts = permissions.includes('money_accounts:read');
  const mayWrite = permissions.includes('payments:write');
  const mayPay = mayWrite && mayAccounts;
  const [cancelling, setCancelling] = useState<GstPayment | null>(null);
  // A cancelled row's button is gone, so focus goes to the list's heading rather than falling to the body.
  const listHeading = useRef<HTMLHeadingElement>(null);
  const money = useApiQuery(listMoneyAccounts, {}, { enabled: mayRead && mayAccounts });
  const list = useApiList(listGstPayments, { filter: {} }, { enabled: mayRead });
  const columns: Column<GstPayment>[] = [
    { id: 'number', header: t('gst.pay.col.number'), cell: (p) => p.number },
    { id: 'date', header: t('gst.pay.col.date'), cell: (p) => formatDate(p.businessDate) },
    // The two challan numbers share a column, so Cancel at the end stays in view on a laptop (RAD-277).
    { id: 'challan', header: `${t('gst.pay.cpin')}, ${t('gst.pay.cin')}`, cell: (p) => <>{p.cpin}<br />{p.cin}</> },
    // The list names the account only by its id; the names need money_accounts:read.
    ...(mayAccounts ? [{ id: 'account', header: t('gst.pay.account'),
      cell: (p: GstPayment) => money.data?.items.find((a) => a.id === p.accountId)?.name ?? '' }] : []),
    ...HEADS.map((h): Column<GstPayment> => ({ id: h, header: t(`gst.r1.col.${h}`), numeric: true, cell: (p) => formatMoney(p[h]) })),
    { id: 'amount', header: t('gst.pay.col.amount'), numeric: true, total: (p) => p.amount, cell: (p) => formatMoney(p.amount) },
    { id: 'status', header: t('gst.pay.col.status'), cell: (p) => t(p.cancelled ? 'gst.pay.status.cancelled' : 'gst.pay.status.recorded') },
    ...(mayWrite ? [{ id: 'actions', header: t('admin.users.col.actions'), cell: (p: GstPayment) => (p.cancelled ? null : (
      <button type="button" className="kit-button" aria-label={t('gst.pay.cancel.open', { number: p.number })}
        onClick={() => setCancelling(p)}>{t('gst.pay.cancel.button')}</button>
    )) }] : []),
  ];
  return (
    <>
      <h1>{t('gst.pay.title')}</h1>
      <p>{t('gst.pay.intro')}</p>
      {!mayRead ? <p>{t('gst.pay.cannot')}</p> : (
        <>
          {!mayPay ? null : money.error !== null ? <p role="alert" className="kit-form-alert">{t('gst.pay.noAccounts')}</p>
            : <PaymentForm banks={money.data?.items} />}
          <h2 ref={listHeading} tabIndex={-1}>{t('gst.pay.list')}</h2>
          <DataTable caption={t('gst.pay.list')} columns={columns} rowKey={(p) => p.id} list={list} empty={t('gst.pay.empty')} />
          {cancelling === null ? null : <CancelDialog id={cancelling.id} number={cancelling.number}
            onClose={() => setCancelling(null)} onCancelled={() => listHeading.current?.focus()} />}
        </>
      )}
    </>
  );
}
