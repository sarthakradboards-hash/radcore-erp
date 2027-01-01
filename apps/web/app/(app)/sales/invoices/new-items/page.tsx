'use client';
// New invoice with items (RAD-249, ADR-007 §11): the quick bill's save with a fuller form, for a named customer, on one page. The
// server makes the order, delivery, invoice and receipts together; then the invoice opens, with Print and Send.
import { HomeLink, PageState } from '../../../../../components/ui/page-state.tsx';
import { findParties } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useMemo, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { PageHead } from '../../../../../components/ui/page/page-head.tsx';
import { Form } from '../../../../../components/ui/form/form.tsx';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiSearch } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { customerMasters } from '../../../masters-create.tsx';
import { usePlaces } from '../../deliveries/shared.tsx';
import { PickedField } from '../../picked-field.tsx';
import { boxesOf } from '../../ship-to.tsx';
import { HoldChoice, Preview, usePartyName } from '../../quick-bill/quick-bill-extras.tsx';
import { Balance } from '../../balance.tsx';
import { Counter, Payments, PlaceBox, SubmitLabel } from '../../quick-bill/quick-bill-form.tsx';
import { NEW_DIRECT_INVOICE, newInvoiceSchema, type QuickBillInput } from '../../quick-bill/quick-bill-values.ts';
import { QUICK_BILL_MESSAGES, QUICK_BILL_NEEDS } from '../../quick-bill/shared.ts';
import { useBillSave } from '../../quick-bill/use-bill-save.ts';
import { Sending } from './sending.tsx';

const useParties = (query: string) => useApiSearch(findParties, query, { params: { filter: { sellsTo: true, active: true } } });

function Customer() {
  const partyId = useWatch({ control: useFormContext<QuickBillInput>().control, name: 'partyId' });
  const chosen = usePartyName(partyId);
  return (
    <div>
      <PickedField name="partyId" label={t('sales.party')} hint={t('sales.quick.party.hint')} initial={chosen} useSearch={useParties}
        optionLabel={(p) => p.name} masters={customerMasters} />
      {partyId === '' ? null : <Balance partyId={partyId} />}
    </div>
  );
}

export default function NewDirectInvoicePage() {
  const router = useRouter();
  const { permissions } = useMe();
  const places = usePlaces('');
  const { submit, refused, figures, onFigures, reset } = useBillSave();
  // Holding the invoice empties the form (it is remounted), so it isn't held twice.
  const [round, setRound] = useState(0);
  // The ship-to boxes as last filled from the customer: what differs from it was typed, and is sent.
  // In state, not a ref: the schema built during render holds it. A new one for each emptied form.
  const [filled, setFilled] = useState(() => ({ current: boxesOf(null) }));
  const schema = useMemo(() => newInvoiceSchema(filled), [filled]);
  const heading = useRef<HTMLHeadingElement>(null);
  // Once saved the form is gone until the invoice page arrives: another press would save it again, with a new key.
  const [saved, setSaved] = useState<{ id: string; number: string } | null>(null);
  useCrumb(t('sales.invoice.direct.title'));
  const missing = QUICK_BILL_NEEDS.filter((k) => !permissions.includes(k));
  const title = <PageHead id="new-direct-invoice" title={t('sales.invoice.direct.title')} heading={heading} intro={t('sales.invoice.direct.intro')} />;
  if (missing.length > 0) {
    return <PageState title={t('sales.invoice.direct.title')} action={<HomeLink />}><p role="alert">{t('sales.invoice.direct.forbidden')}</p></PageState>;
  }
  return (
    <>
      {title}
      {/* Seen here; a screen reader hears it once, from later() below. */}
      {round === 0 ? null : (
        <p className="admin-notice">{t('sales.invoice.direct.held')} <Link href="/sales/quick-bill">{t('sales.invoice.direct.held.link')}</Link></p>
      )}
      {/* A select's chosen value is lost if its options arrive after it, so the form waits for the places. */}
      {saved !== null ? (
        <p>{t('sales.invoice.direct.saved', { number: saved.number })} <Link href={`/sales/invoices/${saved.id}`}>{t('sales.quick.done.invoice')}</Link></p>
      ) : !places.ready ? <p>{t('loading')}</p> : (
        <Form key={round} aria-labelledby="new-direct-invoice" schema={schema} saved={false} messages={QUICK_BILL_MESSAGES} defaultValues={NEW_DIRECT_INVOICE}
          onSubmit={async (v) => {
            const sold = await submit(v);
            if (sold === 'held') {
              reset();
              setFilled({ current: boxesOf(null) });
              setRound((n) => n + 1);
              later(t('sales.invoice.direct.held'));
              heading.current?.focus();
            } else {
              setSaved(sold.invoice);
              later(t('sales.invoice.direct.saved', { number: sold.invoice.number }));
              heading.current?.focus();
              // Replaced, so Back from the invoice goes to the list, not to this page.
              router.replace(`/sales/invoices/${sold.invoice.id}`);
            }
          }}>
          <Counter figures={figures}
            before={<><Customer /><TextField name="businessDate" label={t('sales.date')} type="date" /><PlaceBox options={places.options} /><Sending filledRef={filled} /></>}
            foot={<SubmitLabel figures={figures} save="sales.invoice.save" cancel={<Link className="bill-cancel" href="/sales/invoices">{t('sales.cancel')}</Link>} />}>
            <Preview onFigures={onFigures} schema={schema} />
            <Payments left={figures?.left ?? null} hint="sales.invoice.direct.payments.hint" />
            <p className="kit-field-hint">{t('sales.invoice.direct.credit')}</p>
            <TextAreaField name="notes" label={t('sales.quick.notes')} />
            <HoldChoice figures={figures} refused={refused} />
          </Counter>
        </Form>
      )}
    </>
  );
}
