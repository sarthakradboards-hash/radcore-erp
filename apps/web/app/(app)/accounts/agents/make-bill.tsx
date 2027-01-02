'use client';
// An agent's month as a draft purchase bill (D-055; ADR-008 §7c): the agent's own bill number and date go on it; it's
// attached and posted on the bill's page.
import { draftCommissionBill } from '@radcore/lib-service/contract';
import { useRouter } from '../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { useApiMutation } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';

export function MakeBill({ partyId, name, month }: { partyId: string; name: string; month: string }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const make = useApiMutation(draftCommissionBill, { invalidates: [] });
  return (
    <>
      <div className="kit-actions">
        <button type="button" className="kit-button" onClick={() => setOpen(true)}>{t('books.agents.bill.make', { name })}</button>
      </div>
      {!open ? null : (
        <FormDialog onOpenChange={setOpen} title={t('books.agents.bill.make', { name })} schema={draftCommissionBill.input}
          cancel={t('books.agents.bill.cancel')} action={t('books.agents.bill.action')}
          defaultValues={{ partyId, month, supplierInvoiceNumber: '', supplierInvoiceDate: '', hsn: '' }}
          onSubmit={async (v) => {
            const { id } = await make.submit(v);
            router.push(`/purchases/bills/${id}`);
          }}>
          <p>{t('books.agents.bill.body')}</p>
          <TextField name="supplierInvoiceNumber" label={t('books.agents.bill.number')} autoComplete="off" />
          <TextField name="supplierInvoiceDate" label={t('books.agents.bill.date')} type="date" />
          <TextField name="hsn" label={t('books.agents.bill.sac')} hint={t('books.agents.bill.sac.hint')} inputMode="numeric" autoComplete="off" />
        </FormDialog>
      )}
    </>
  );
}
