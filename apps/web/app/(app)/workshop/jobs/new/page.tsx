'use client';
// A new job (RAD-225 on takeInJob, jobs:intake): the customer and the unit are picked from Masters, each box ending with
// Create "…" and Create and edit… (RAD-221), so a party or a model missing on the day is made here. What the desk records
// beyond that is the intake's own: the issue, the warranty (worked out from the serial as it is typed), photos and both
// signatures. The server holds every rule; saving numbers the job and opens it.
import { findParties } from '@radcore/lib-accounts/contract';
import { ITEMS_LEFT, WARRANTIES, findJobDevice, listJobModels, takeInJob } from '@radcore/lib-service/contract';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useEffect, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { CheckboxesField, RadioField, SelectField, TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { ApiError, callContract } from '../../../../../lib/api-client.ts';
import { useApiMutation, useApiQuery, useApiSearch } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { customerMasters } from '../../../masters-create.tsx';
import { PickedField } from '../../../sales/picked-field.tsx';
import { Rider } from '../../../stock/units/[id]/rider.tsx';
import { PhotoPicker, SignaturePad } from '../../intake/uploads.tsx';
import { MayNotSave } from '../../../may-save.tsx';

const MESSAGES = Object.fromEntries(['warranty_override', 'rider_needed', 'not_a_model', 'type_from_model', 'company_profile_incomplete', 'not_ready', 'upload_refused', 'wrong_file_kind',
  'too_many_files'].map((code) => [code, t(`jobs.err.${code}` as MessageKey)]));
const sign = z.string().min(1, t('jobs.intake.sign.needed'));
const schema = z.object({
  partyId: z.string().min(1, t('jobs.new.party.err')), itemId: z.string().min(1, t('jobs.new.unit.err')), productTypeId: z.string(),
  serialNo: z.string().trim(), colour: z.string().trim(), issue: z.string().trim().min(1, t('jobs.intake.issue')), note: z.string().trim(),
  itemsLeft: z.array(z.enum(ITEMS_LEFT)), warranty: z.enum(WARRANTIES), warrantyReason: z.string().trim(),
  photoIds: z.array(z.string()), customerSignatureId: sign, receiverSignatureId: sign,
});
const BLANK: z.input<typeof schema> = { partyId: '', itemId: '', productTypeId: '', serialNo: '', colour: '', issue: '', note: '', itemsLeft: [], warranty: 'non_warranty',
  warrantyReason: '', photoIds: [], customerSignatureId: '', receiverSignatureId: '' };
const orNull = (s: string) => (s === '' ? null : s);

const useParties = (query: string) => useApiSearch(findParties, query, { params: { filter: { sellsTo: true, active: true } } });
/** Only the models the workshop services (the server refuses any other), matched by name or SKU. */
function useModels(query: string) {
  const q = useApiQuery(listJobModels, {});
  const wanted = query.trim().toLowerCase();
  const items = (q.data?.items ?? []).filter((m) => `${m.name} ${m.sku}`.toLowerCase().includes(wanted))
    .map((m) => ({ id: m.itemId, name: m.name, sku: m.sku }));
  return { items, isFetching: q.isFetching, error: q.error };
}

/** The unit's details: its product type when its model has none, and the warranty its serial and model give, set as they are typed. */
function Unit() {
  const { control, setValue } = useFormContext<z.input<typeof schema>>();
  const [itemId, serialNo, warranty] = useWatch({ control, name: ['itemId', 'serialNo', 'warranty'] });
  const models = useApiQuery(listJobModels, {});
  const fromModel = models.data?.items.find((m) => m.itemId === itemId)?.productTypeId ?? null;
  // A model's own type is not the desk's to choose: the server refuses one sent beside it.
  useEffect(() => { if (fromModel !== null) setValue('productTypeId', ''); }, [fromModel, setValue]);
  const [worked, setWorked] = useState<string | null>(null);
  // The unit whose rider is asked for, and the serial and model it was looked up by: changed since, it's not shown.
  const [riderFor, setRiderFor] = useState<{ id: string; key: string } | null>(null);
  const asking = riderFor !== null && riderFor.key === `${serialNo}|${itemId}` ? riderFor.id : null;
  const [recorded, setRecorded] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  // Only the latest lookup's answer is applied; a slow earlier one must not overwrite it.
  useEffect(() => {
    if (itemId === '' && serialNo === '') return;
    let latest = true;
    const wait = setTimeout(() => {
      callContract(findJobDevice, { ...(serialNo === '' ? {} : { serialNo }), ...(itemId === '' ? {} : { itemId }) }).then((d) => {
        if (!latest) return;
        setProblem(null);
        setWorked(d.warranty);
        setRiderFor(d.riderNeeded && d.unitId !== null ? { id: d.unitId, key: `${serialNo}|${itemId}` } : null);
        setValue('warranty', d.warranty);
      }, (e: unknown) => { if (latest) setProblem(e instanceof ApiError ? e.envelope.message : t('jobs.err.offline')); });
    }, 500);
    return () => { latest = false; clearTimeout(wait); };
  }, [itemId, serialNo, setValue, recorded]);
  return (
    <>
      {/* In its place from the start, so choosing a model moves nothing. */}
      {fromModel === null ? (
        <SelectField name="productTypeId" label={t('jobs.intake.productType')} placeholder={t('jobs.intake.productType.pick')}
          options={(models.data?.types ?? []).map((x) => ({ value: x.id, label: x.name }))} />
      ) : (
        <div className="kit-field">
          <label htmlFor="unit-type">{t('jobs.intake.productType')}</label>
          <input id="unit-type" type="text" readOnly value={models.data?.types.find((x) => x.id === fromModel)?.name ?? ''} />
        </div>
      )}
      <TextField name="serialNo" label={t('jobs.intake.serial')} autoComplete="off" />
      {problem === null ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      {asking === null ? null : (
        <>
          <p role="status">{t('jobs.intake.riderNeeded')}</p>
          <Rider key={asking} id={asking} forSerial={serialNo} franchise rider={null} onSaved={() => setRecorded((n) => n + 1)} />
        </>
      )}
      <TextField name="colour" label={t('jobs.intake.colour')} autoComplete="off" />
      <RadioField name="warranty" label={t('jobs.intake.warranty')} options={WARRANTIES.map((v) => ({ value: v, label: t(`jobs.warranty.${v}` as MessageKey) }))} />
      {/* Said, not shown: the choice changes under a screen reader's user, and a toast is in the way. */}
      <p role="status" className="visually-hidden">{worked === null || asking !== null ? '' : t(`jobs.warranty.${worked}` as MessageKey)}</p>
      {worked === null || (worked === warranty && asking === null) ? null : (
        <TextField name="warrantyReason" label={t('jobs.intake.warrantyReason')} hint={t('jobs.intake.warrantyReason.hint')} autoComplete="off" />
      )}
    </>
  );
}

export default function NewJobPage() {
  const router = useRouter();
  const may = useMe().permissions.includes('jobs:intake');
  const save = useApiMutation(takeInJob);
  if (!may) return <MayNotSave />;
  return (
    <>
      <h1 id="new-job">{t('jobs.new')}</h1>
      <Form schema={schema} saved={false} messages={MESSAGES} defaultValues={BLANK} aria-labelledby="new-job"
        onSubmit={async (v) => {
          const done = await save.submit({
            partyId: v.partyId, customer: null, itemId: v.itemId, modelText: null, productTypeId: orNull(v.productTypeId), serialNo: orNull(v.serialNo),
            colour: orNull(v.colour), issue: v.issue, note: orNull(v.note), itemsLeft: v.itemsLeft, warranty: v.warranty, warrantyReason: orNull(v.warrantyReason),
            photoIds: v.photoIds, customerSignatureId: v.customerSignatureId, receiverSignatureId: v.receiverSignatureId,
          });
          later(t('jobs.intake.done', { number: done.number }));
          router.push(`/workshop/jobs/${done.id}`);
        }}>
        <PickedField name="partyId" label={t('jobs.new.party')} hint={t('jobs.new.party.hint')} initial={null} useSearch={useParties}
          optionLabel={(p) => p.name} masters={customerMasters} />
        <PickedField name="itemId" label={t('jobs.new.unit')} hint={t('jobs.new.unit.hint')} initial={null} useSearch={useModels}
          optionLabel={(i) => i.name} optionDetail={(i) => i.sku} />
        <Unit />
        <TextAreaField name="issue" label={t('jobs.intake.issue')} rows={3} />
        <TextAreaField name="note" label={t('jobs.intake.note')} rows={2} />
        <CheckboxesField name="itemsLeft" label={t('jobs.intake.left')} options={ITEMS_LEFT.map((v) => ({ value: v, label: t(`jobs.left.${v}` as MessageKey) }))} />
        <PhotoPicker />
        <fieldset className="kit-fields">
          <legend>{t('jobs.intake.signatures')}</legend>
          <SignaturePad name="customerSignatureId" label={t('jobs.intake.sign.customer')} />
          <SignaturePad name="receiverSignatureId" label={t('jobs.intake.sign.receiver')} />
        </fieldset>
        <SubmitButton>{t('jobs.intake.save')}</SubmitButton>
      </Form>
    </>
  );
}
