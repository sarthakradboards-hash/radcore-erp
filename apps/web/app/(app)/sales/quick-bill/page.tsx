'use client';
// The counter quick bill (RAD-124 on RAD-115's contracts): a sale in one save, or held for an approval and completed once it is
// given. It needs sales:write, deliveries:write and invoices:write (the server refuses without them); the screen checks the three
// and says so when one is missing. While the bill is made up the server's preview shows its total, what the payments leave and which
// checks need an approval; once more right before the save, and if the total moved since the cashier looked, the save waits for them to
// look again. A bill a check refuses (needs_override) can be held; held bills are listed below to complete or discard. When a bill is
// saved or completed the page shows what the server worked out.
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { getParty } from '@radcore/lib-accounts/contract';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { HeldBills } from './held-bills.tsx';
import { clearHandOver, peekHandOver } from './walk-in-handoff.ts';
import { QuickBillDone, type Sold } from './quick-bill-done.tsx';
import { PageHead } from '../../../../components/ui/page/page-head.tsx';
import { StatusBar } from '../../../../components/ui/record/record.tsx';
import { QuickBillForm, type Step } from './quick-bill-form.tsx';
import { NEW_QUICK_BILL } from './quick-bill-values.ts';
import { QUICK_BILL_NEEDS } from './shared.ts';
import { useBillSave } from './use-bill-save.ts';

// The walk-in form (RAD-123) opens this for a customer already in Masters with only their id in the address (`?party=`); their phone is
// read from the party, for someone who may see it. A number that is not a customer yet comes in memory (walk-in-handoff.ts), name too,
// never in the address. Either goes into the first bill only. An id this person can't read opens a blank bill and says so.
export default function QuickBillPage() {
  return <Suspense fallback={<p aria-busy="true">{t('loading')}</p>}><QuickBill /></Suspense>;
}

function QuickBill() {
  const party = useSearchParams().get('party') ?? '';
  const known = useApiQuery(getParty, { id: party }, { enabled: party !== '' });
  const [handed] = useState(peekHandOver);
  useEffect(() => clearHandOver(), []);
  if (party !== '' && known.data === undefined && known.error === null) return <p aria-busy="true">{t('loading')}</p>;
  const phone = known.data === undefined ? handed?.phone ?? '' : typeof known.data.phone === 'string' ? known.data.phone : '';
  const prefilled = { ...NEW_QUICK_BILL, contactPhone: phone, buyer: { ...NEW_QUICK_BILL.buyer, name: handed?.name ?? '', phone: handed?.phone ?? '' },
    ...(known.data === undefined ? {} : { partyId: party, customer: 'named' as const }) };
  return <QuickBillScreen prefilled={prefilled} unreadable={party !== '' && known.data === undefined} />;
}

function QuickBillScreen({ prefilled, unreadable }: { prefilled: typeof NEW_QUICK_BILL; unreadable: boolean }) {
  const { permissions } = useMe();
  const { submit, refused, figures, onFigures, reset } = useBillSave();
  const [done, setDone] = useState<Sold | null>(null);
  // The mobile number the finished bill had, to offer for WhatsApp (a held bill completed later has none).
  const [phone, setPhone] = useState('');
  // Starting another bill remounts the form, so nothing of the last one stays in it.
  const [round, setRound] = useState(0);
  const [heldNote, setHeldNote] = useState(false);
  const [step, setStep] = useState<Step>('items');
  // Focus goes to the page heading after an action that ends a bill (saved, held, completed, or the next one begun), not on the first draw.
  const heading = useRef<HTMLHeadingElement>(null);
  const acted = useRef(false);
  useEffect(() => { if (acted.current) heading.current?.focus(); acted.current = true; }, [done, round, heldNote]);
  const next = () => { setDone(null); setPhone(''); reset(); setHeldNote(false); setStep('items'); setRound((n) => n + 1); };
  const missing = QUICK_BILL_NEEDS.filter((k) => !permissions.includes(k));
  if (missing.length > 0) {
    return <PageState title={t('sales.quick.title')} action={<HomeLink />}><p>{t('sales.quick.err.forbidden')}</p></PageState>;
  }
  const completed = (sold: Sold, mobile = '') => { setPhone(mobile); setDone(sold); later(t('sales.quick.saved', { number: sold.invoice.number })); };
  const held = <HeldBills onCompleted={(sold) => completed(sold)} onDiscarded={() => heading.current?.focus()} />;
  return (
    <>
      <PageHead id="quick-bill" title={t('sales.quick.title')} heading={heading} intro={t('sales.quick.intro')}
        badge={done === null ? <StatusBar label={t('sales.quick.steps')} current={step}
          steps={[{ key: 'items', label: t('sales.quick.step.items') }, { key: 'payment', label: t('sales.quick.step.payment') }]} /> : null} />
      {unreadable ? <p role="status" className="admin-notice">{t('sales.quick.party.unreadable')}</p> : null}
      {done === null ? (
        <>
          {heldNote ? <p role="status" className="admin-notice">{t('sales.quick.held')}</p> : null}
          <QuickBillForm key={round} labelledBy="quick-bill" initial={round === 0 ? prefilled : NEW_QUICK_BILL} refused={refused} figures={figures} onFigures={onFigures} below={held} step={step} onStep={setStep}
            onSubmit={async (v) => {
              const sold = await submit(v);
              if (sold === 'held') {
                next();
                setHeldNote(true);
                later(t('sales.quick.held'));
              } else completed(sold, v.phone);
            }} />
        </>
      ) : <><QuickBillDone sold={done} phone={phone} onNext={next} />{held}</>}
    </>
  );
}
