'use client';
// New quotation from a lead (RAD-224; BRD AC-04): the quote form, saved through the lead convert route, which links the
// matching customer or makes one in Masters, and marks the lead converted. The server decides who the customer is.
import { PageState } from '../../../../../../components/ui/page-state.tsx';
import { getLead, listLeads } from '@radcore/lib-crm/contract';
import { listQuotes, quoteLead } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useMe } from '../../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { LeadQuoteForm } from '../../../../sales/document-form.tsx';
import { SALES_MESSAGES } from '../../../../sales/shared.tsx';
import { LEAD_MESSAGES } from '../../../shared.ts';

const MESSAGES: Partial<Record<string, string>> = {
  ...SALES_MESSAGES, ...Object.fromEntries((['choose_party', 'gstin_taken', 'counter_customer_only', 'forbidden'] as const)
    .map((c) => [c, t(`sales.lead.err.${c}`)])),
  buyer_details_required: t('sales.lead.err.buyer_details_required'),
  lead_taken: LEAD_MESSAGES['lead_taken'], not_found: LEAD_MESSAGES['not_found'],
};

export default function LeadQuotePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const may = useMe().permissions;
  const mayQuote = ['leads:write', 'sales:write', 'sales:read'].every((p) => (may as readonly string[]).includes(p));
  const q = useApiQuery(getLead, { id });
  // Its own limit: the lead page reads this list as pages, which may not share a cache entry with one read.
  const quotes = useApiQuery(listQuotes, { filter: { leadId: id }, limit: 100 }, { enabled: mayQuote });
  const live = quotes.data?.items.find((x) => x.status !== 'declined' && x.status !== 'expired');
  // Once shown, the form stays: a quote made meanwhile is linked above it, and what was typed isn't lost.
  const [writing, setWriting] = useState(false);
  const free = quotes.isFetchedAfterMount && quotes.data !== undefined && live === undefined;
  if (free && !writing) setWriting(true);
  // The server found a quote made meanwhile (another tab or person) and saved nothing.
  const [older, setOlder] = useState<string | null>(null);
  const quote = useApiMutation(quoteLead, { invalidates: [getLead, listLeads, listQuotes] });
  const back = <p><Link href={`/crm/leads/${id}`}>{t('sales.lead.back')}</Link></p>;
  const failed = (text: string, retry: () => unknown) => (
    <>{back}<div role="alert" className="kit-form-alert">{text} <button type="button" className="kit-button" onClick={() => void retry()}>{t('error.retry')}</button></div></>
  );
  if (!mayQuote) return <PageState title={t('state.noAccess')} action={back}><p>{t('sales.lead.cannot')}</p></PageState>;
  // A failed background refresh keeps what is on screen: only a first read that fails replaces it.
  if (q.data === undefined && q.error !== null) return failed(t('crm.missing'), q.refetch);
  if (quotes.data === undefined && quotes.error !== null) return failed(t('crm.lead.docsFailed'), quotes.refetch);
  if (q.data === undefined || (!writing && !quotes.isFetchedAfterMount)) return <p>{t('loading')}</p>;
  const already = older !== null || live === undefined || quote.isPending ? null : (
    <p className="admin-notice">{t('sales.lead.live')} <Link href={`/sales/quotes/${live.id}`}>{t('crm.lead.quote', { number: live.number ?? t('sales.draft') })}</Link></p>
  );
  if (!writing && live !== undefined) return <>{back}<h1>{t('crm.action.quote')}</h1>{already}</>;
  return (
    <>
      {back}
      <h1 id="lead-quote">{t('crm.action.quote')}</h1>
      <p>{t('sales.lead.intro')}</p>
      {already}
      {older === null ? null : (
        <p role="alert" className="kit-form-alert">{t('sales.lead.notSaved')} <Link href={`/sales/quotes/${older}`}>{t('sales.lead.open')}</Link></p>
      )}
      <LeadQuoteForm labelledBy="lead-quote" leadName={q.data.name ?? ''} messages={MESSAGES}
        onSubmit={async (v) => {
          const { quoteId, partyCreated, existing } = await quote.submit({ id, ...v });
          if (existing) { setOlder(quoteId); return; }
          // A customer nobody picked was matched by phone or GSTIN: say so, as a shared phone can find the wrong one.
          later(partyCreated ? t('sales.lead.savedNew') : v.partyId === undefined ? t('sales.lead.savedLinked') : t('sales.quote.saved'));
          router.push(`/sales/quotes/${quoteId}`);
        }} />
    </>
  );
}
