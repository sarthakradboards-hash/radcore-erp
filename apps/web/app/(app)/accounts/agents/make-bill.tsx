'use client';
// Each agent's commission up to the month shown, against what's on a bill already, and the draft purchase bill for the
// rest (D-055; ADR-008 §7c). The agent's own bill number and date go on it; it's attached and posted on the bill's page.
import { dec, formatMoney, indiaDate } from '@radcore/lib-common';
import { listPurchaseBills } from '@radcore/lib-purchasing/contract';
import { draftCommissionBill, listCommissionBills } from '@radcore/lib-service/contract';
import { useState } from 'react';
import { useRouter } from '../../../../components/ui/page-router.ts';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { FailedNote } from '../../../../components/ui/page-state.tsx';
import { TabTitle, Table } from '../../../../components/ui/table/table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { monthText } from '../../../../lib/month.ts';

export function CommissionBills({ month }: { month: string }) {
  const mayBill = useMe().permissions.includes('bills:write');
  const [agent, setAgent] = useState<{ partyId: string; name: string } | null>(null);
  const router = useRouter();
  const make = useApiMutation(draftCommissionBill, { invalidates: [listPurchaseBills, listCommissionBills] });
  const list = useApiQuery(listCommissionBills, { month }, { enabled: month !== '' });
  const begun = month <= indiaDate(new Date()).slice(0, 7);
  const title = t('books.agents.bill.title', { month: monthText(month) });
  return (
    <section>
      <h2>{title}</h2>
      {list.error !== null ? <FailedNote error={list.error} retry={() => { void list.refetch(); }} />
        : list.data === undefined ? <p>{t('loading')}</p>
        : list.data.items.length === 0 ? <p>{t('books.agents.bill.empty')}</p>
        : (
          // The heading says it: the caption is for screen readers.
          <TabTitle.Provider value={title}><Table stack caption={title} rows={list.data.items} rowKey={(r) => r.partyId} columns={[
              { header: t('books.agents.bill.col.agent'), cell: (r) => r.name },
              { header: t('books.agents.bill.col.due'), numeric: true, cell: (r) => formatMoney(r.due) },
              { header: t('books.agents.bill.col.billed'), numeric: true, cell: (r) => formatMoney(r.billed) },
              { header: t('books.agents.bill.col.left'), numeric: true, cell: (r) => formatMoney(r.left) },
              { header: t('books.agents.bill.col.action'), cell: (r) => {
                if (r.laterMonth !== null) return t('books.agents.bill.later', { month: monthText(r.laterMonth) });
                if (dec(r.left).lt(0)) return t('books.agents.bill.over');
                if (dec(r.left).isZero()) return t('books.agents.bill.none');
                if (!mayBill || !begun) return '—';
                return (
                  <button type="button" className="kit-button" aria-label={t('books.agents.bill.make', { name: r.name })} onClick={() => setAgent(r)}>{t('books.agents.bill.make.short')}</button>
                );
              } },
            ]} /></TabTitle.Provider>
        )}
      {agent === null ? null : (
        <FormDialog onOpenChange={() => setAgent(null)} title={t('books.agents.bill.make', { name: agent.name })} schema={draftCommissionBill.input}
          cancel={t('books.agents.bill.cancel')} action={t('books.agents.bill.action')}
          defaultValues={{ partyId: agent.partyId, month, supplierInvoiceNumber: '', supplierInvoiceDate: '', hsn: '' }}
          onSubmit={async (v) => {
            const made = await make.submit(v);
            router.push(`/purchases/bills/${made.id}`);
          }}>
          <p>{t('books.agents.bill.body', { month: monthText(month) })}</p>
          <TextField name="supplierInvoiceNumber" label={t('books.agents.bill.number')} autoComplete="off" />
          <TextField name="supplierInvoiceDate" label={t('books.agents.bill.date')} type="date" />
          <TextField name="hsn" label={t('books.agents.bill.sac')} hint={t('books.agents.bill.sac.hint')} inputMode="numeric" autoComplete="off" />
        </FormDialog>
      )}
    </section>
  );
}
