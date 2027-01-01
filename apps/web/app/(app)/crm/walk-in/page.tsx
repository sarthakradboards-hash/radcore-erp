'use client';
// The counter's walk-in form (RAD-123 on RAD-106's captureLead and RAD-115's quick bill): the phone first, then who they are if the
// number is a customer already, else a name, what they want and how the visit ended. Nothing new on the server: a customer is found
// by phone as Quick bill finds one (parties:contact), and an open enquiry is found by capture itself, which joins a number's lead
// instead of making a second (RC-142). "Buying now" opens Quick bill with the phone and the customer filled in.
import { findParties } from '@radcore/lib-accounts/contract';
import { captureLead, getLeadLists, listLeads, moveLead, updateLead } from '@radcore/lib-crm/contract';
import { dateString, indiaDate, isMasked } from '@radcore/lib-common';
import { useRouter } from '../../../../components/ui/page-router.ts';
import { useEffect, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { RadioField, SelectField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { QUICK_BILL_NEEDS } from '../../sales/quick-bill/shared.ts';
import { handOver } from '../../sales/quick-bill/walk-in-handoff.ts';
import { CRM_MESSAGES, emptyIsLeftOut } from '../shared.ts';
import { SourceField } from '../source-field.tsx';

const shape = captureLead.input.shape;
const OUTCOMES = ['buying', 'follow_up', 'looking', 'lost'] as const;
const schema = z.object({
  phone: shape.phone, name: emptyIsLeftOut(shape.name), modelWanted: emptyIsLeftOut(shape.modelWanted),
  sourceId: emptyIsLeftOut(shape.sourceId),
  outcome: z.enum(OUTCOMES), partyId: z.string(), followUpOn: emptyIsLeftOut(dateString().optional()), lostReasonId: z.string(),
}).refine((v) => v.outcome !== 'lost' || v.lostReasonId !== '', { path: ['lostReasonId'], error: t('crm.move.needsReason') })
  // Judged before anything is saved: the server would refuse a past day only after the lead is in (D-077).
  .refine((v) => v.outcome !== 'follow_up' || v.followUpOn === undefined || v.followUpOn >= indiaDate(new Date()),
    { path: ['followUpOn'], error: t('crm.err.past_follow_up') });

// Quick bill is opened with a customer's id only: a phone number never goes in the address (history, logs, shared links), so a number that
// is not a customer yet is handed over in memory (walk-in-handoff.ts). Buying now saves no lead, so pressing it twice makes none.

/** Who the typed number is, as far as this person may see: only parties:contact can look a customer up by phone. */
function Visit() {
  const { control, setFocus, setValue, getValues } = useFormContext<z.input<typeof schema>>();
  const phone = useWatch({ control, name: 'phone' }).trim();
  const outcome = useWatch({ control, name: 'outcome' });
  const { permissions } = useMe();
  const may = permissions.includes('parties:contact');
  const unbillable = QUICK_BILL_NEEDS.some((k) => !permissions.includes(k));
  const enough = phone.replaceAll(/\D/g, '').length >= 10;
  const found = useApiList(findParties, { filter: { phone, sellsTo: true, active: true } }, { enabled: may && enough });
  const reasons = useApiQuery(getLeadLists, {}, { enabled: outcome === 'lost' }).data?.lostReasons.filter((r) => r.active) ?? [];
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; setFocus('phone'); } }, [setFocus]);
  // Phones may be shared (D-072): with several customers none is taken until the person says who it is.
  const several = found.items.length > 1;
  const chosen = useWatch({ control, name: 'partyId' });
  const party = several ? found.items.find((p) => p.id === chosen) : found.items[0];
  // A customer we know: their name is theirs, not typed, and the visit can still be recorded or turned into a bill.
  const partyId = party?.id ?? '';
  const filled = useRef(false);
  useEffect(() => {
    if (party !== undefined) { setValue('name', party.name); setValue('partyId', party.id); filled.current = true; }
    else if (filled.current || getValues('partyId') !== '') { setValue('name', ''); setValue('partyId', ''); filled.current = false; }
  }, [party, setValue, getValues]);
  return (
    <>
      <TextField name="phone" label={t('crm.walkin.phone')} hint={t('crm.walkin.phone.hint')} type="tel" inputMode="tel" autoComplete="off" />
      {!may ? <p className="kit-field-hint">{t('crm.walkin.nolookup')}</p> : null}
      {may && enough && found.isPending && found.error === null ? <p aria-busy="true">{t('crm.walkin.checking')}</p> : null}
      {/* A failed look is said so: it must never read as "no such customer". */}
      {found.error !== null && party === undefined ? <p role="alert" className="kit-form-alert">{t('crm.walkin.lookup.err')}</p> : null}
      {several ? (
        <RadioField name="partyId" label={t('crm.walkin.several')} options={[
          ...found.items.map((p) => ({ value: p.id, label: [p.name, isMasked(p.city) ? null : p.city, p.gstin].filter(Boolean).join(', ') })),
          { value: '', label: t('crm.walkin.several.none') },
        ]} />
      ) : null}
      {party !== undefined ? <p className="admin-notice" role="status">{t('crm.walkin.known', { name: party.name })}</p> : null}
      {may && enough && !found.isPending && found.error === null && found.items.length === 0 ? <p className="kit-field-hint">{t('crm.walkin.new')}</p> : null}
      {partyId === '' ? <TextField name="name" label={t('crm.capture.name')} autoComplete="off" /> : (
        // A customer's name is theirs: shown as the kit shows a value that isn't an input, and sent as the form's own value.
        <div className="kit-field" role="group" aria-labelledby="walk-in-name">
          <span id="walk-in-name" className="kit-field-label">{t('crm.capture.name')}</span>
          <p className="kit-field-value">{party?.name}</p>
        </div>
      )}
      {/* The same outcomes for a customer we know and for anyone else. */}
      <>
          <TextField name="modelWanted" label={t('crm.walkin.interest')} hint={t('crm.walkin.interest.hint')} autoComplete="off" />
          <SourceField channel="walk_in" />
          <RadioField name="outcome" label={t('crm.walkin.outcome')} options={[
            { value: 'buying', label: t('crm.walkin.outcome.buying'), disabled: unbillable, ...(unbillable ? { detail: t('crm.walkin.cannotBill') } : {}) }, { value: 'follow_up', label: t('crm.walkin.outcome.follow_up') },
            { value: 'looking', label: t('crm.walkin.outcome.looking') }, { value: 'lost', label: t('crm.walkin.outcome.lost') },
          ]} />
          {outcome === 'follow_up' ? <TextField name="followUpOn" label={t('crm.walkin.followUpOn')} hint={t('crm.walkin.followUpOn.hint')} type="date" min={indiaDate(new Date())} /> : null}
          {outcome === 'lost' ? (
            <SelectField name="lostReasonId" label={t('crm.move.reason')} placeholder={t('crm.move.reason.pick')} options={reasons.map((r) => ({ value: r.id, label: r.label }))} />
          ) : null}
          <SubmitButton>{t(outcome === 'buying' ? 'crm.walkin.save.buying' : 'crm.walkin.save')}</SubmitButton>
      </>
    </>
  );
}

export default function WalkInPage() {
  const router = useRouter();
  const mayWrite = useMe().permissions.includes('leads:write');
  const capture = useApiMutation(captureLead, { invalidates: [listLeads] });
  const update = useApiMutation(updateLead, { invalidates: [listLeads] });
  const move = useApiMutation(moveLead, { invalidates: [listLeads] });
  // The number is captured once: a second step that failed is retried without capturing (and telling the owner) again.
  const captured = useRef<{ phone: string; id?: string | undefined; repeat: boolean } | null>(null);
  // Set when the visit joined an enquiry this person can't open: what they typed could not be kept on it, and stays in the boxes.
  const [notKept, setNotKept] = useState(false);
  // The earlier numbers whose second step failed, when the person then typed another one: said before anything else is saved, so it is read.
  const [leftBehind, setLeftBehind] = useState<{ phone: string; mine: boolean }[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <>
      <h1 id="walk-in" ref={heading} tabIndex={-1}>{t('crm.walkin.title')}</h1>
      <p>{t('crm.walkin.intro')}</p>
      {mayWrite ? null : <p className="admin-notice">{t('crm.capture.cannot')}</p>}
      {leftBehind.map((b) => <p key={b.phone} role="status" className="admin-notice">{t(b.mine ? 'crm.walkin.leftBehind' : 'crm.walkin.leftBehindHidden', { phone: b.phone })}</p>)}
      {notKept ? <p role="status" className="admin-notice">{t('crm.walkin.notKept')}</p> : null}
      <Form aria-labelledby="walk-in" schema={schema} saved={false} messages={CRM_MESSAGES}
        defaultValues={{ phone: '', name: '', partyId: '', modelWanted: '', sourceId: '', outcome: 'follow_up', followUpOn: '', lostReasonId: '' }}
        onSubmit={async (v) => {
          if (v.outcome === 'buying') { if (v.partyId !== '') router.push(`/sales/quick-bill?party=${v.partyId}`);
            else { handOver(v.phone, v.name ?? ''); router.push('/sales/quick-bill'); }
            return; }
          if (captured.current !== null && captured.current.phone !== v.phone) {
            const left = { phone: captured.current.phone, mine: captured.current.id !== undefined };
            setLeftBehind((all) => [...all, left]);
            setNotKept(false);
            captured.current = null;
            heading.current?.focus();
            return; // save again to go on with this number
          }
          const got = captured.current?.phone === v.phone ? captured.current
            : { phone: v.phone, ...(await capture.submit({ phone: v.phone, source: 'walk_in', ...(v.name === undefined ? {} : { name: v.name }),
              ...(v.sourceId === undefined ? {} : { sourceId: v.sourceId }) })) };
          captured.current = got;
          const { id, repeat } = got;
          // A day typed before the outcome changed is hidden, so it isn't sent.
          const followUpOn = v.outcome === 'follow_up' ? v.followUpOn : undefined;
          const extras = v.modelWanted !== undefined || followUpOn !== undefined || v.outcome === 'lost';
          if (id === undefined && extras) {
            // The server keeps nothing of a visit on an enquiry its person can't open, so say what wasn't saved and stay put.
            setNotKept(true);
            heading.current?.focus();
            return;
          }
          if (id !== undefined) {
            if (v.modelWanted !== undefined || followUpOn !== undefined) {
              await update.submit({ id, ...(v.modelWanted === undefined ? {} : { modelWanted: v.modelWanted }), ...(followUpOn === undefined ? {} : { followUpOn }) });
            }
            if (v.outcome === 'lost') await move.submit({ id, stage: 'lost', lostReasonId: v.lostReasonId });
          }
          captured.current = null;
          later(t(!repeat ? 'crm.capture.added' : id === undefined ? 'crm.capture.joinedHidden' : 'crm.capture.joined'));
          router.push(id === undefined ? '/crm/leads' : `/crm/leads/${id}`);
        }}>
        <Visit />
      </Form>
    </>
  );
}
