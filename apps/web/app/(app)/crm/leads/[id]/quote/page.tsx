'use client';
// New quotation from a lead (RAD-224; BRD AC-04): the quote form, saved through the lead convert route, which links the
// matching customer or makes one in Masters, and marks the lead converted. The server decides who the customer is.
import { getLead, listLeads } from '@radcore/lib-crm/contract';
import { listQuotes, quoteLead } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { later } from '../../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { LeadQuoteForm } from '../../../../sales/document-form.tsx';
import { SALES_MESSAGES } from '../../../../sales/shared.tsx';
import { LEAD_MESSAGES } from '../../../shared.ts';

const MESSAGES: Partial<Record<string, string>> = {
  ...SALES_MESSAGES, ...Object.fromEntries((['choose_party', 'gstin_taken', 'counter_customer_only', 'forbidden'] as const)
    .map((c) => [c, t(`sales.lead.err.${c}`)])),
  lead_taken: LEAD_MESSAGES['lead_taken'], not_found: LEAD_MESSAGES['not_found'],
};

export default function LeadQuotePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const q = useApiQuery(getLead, { id });
  const quote = useApiMutation(quoteLead, { invalidates: [getLead, listLeads, listQuotes] });
  const back = <p><Link href={`/crm/leads/${id}`}>{t('sales.lead.back')}</Link></p>;
  if (q.error !== null) return <>{back}<p role="alert" className="kit-form-alert">{t('crm.missing')}</p></>;
  if (q.data === undefined) return <p>{t('loading')}</p>;
  return (
    <>
      {back}
      <h1 id="lead-quote">{t('crm.action.quote')}</h1>
      <p>{t('sales.lead.intro')}</p>
      <LeadQuoteForm labelledBy="lead-quote" leadName={q.data.name ?? ''} messages={MESSAGES}
        onSubmit={async (v) => {
          const { quoteId, partyCreated } = await quote.submit({ id, ...v });
          later(partyCreated ? t('sales.lead.savedNew') : t('sales.quote.saved'));
          router.push(`/sales/quotes/${quoteId}`);
        }} />
    </>
  );
}
