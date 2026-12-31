'use client';
// A new invoice (RAD-125): a draft, which gets its number only when it's posted.
import { createInvoice, listInvoices } from '@radcore/lib-sales/contract';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { InvoiceForm, NEW_INVOICE } from '../invoice-form.tsx';
import { MaySave } from '../../../may-save.tsx';

export default function NewInvoicePage() {
  const router = useRouter();
  const create = useApiMutation(createInvoice, { invalidates: [listInvoices] });
  return (
    <MaySave by={createInvoice}>
      <h1 id="new-invoice">{t('sales.invoice.new.title')}</h1>
      <InvoiceForm labelledBy="new-invoice" initial={NEW_INVOICE} submit={t('sales.invoice.save')}
        onSubmit={async (v) => {
          const { id } = await create.submit(v);
          later(t('sales.invoice.saved'));
          router.push(`/sales/invoices/${id}`);
        }} />
    </MaySave>
  );
}
