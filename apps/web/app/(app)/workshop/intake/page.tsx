'use client';
// Taking a device in at the desk (RAD-180 on lib-service's contracts, jobs:intake): the customer found by phone, the
// device and its warranty, what was left with it, photos and both signatures; saving numbers the job (S…) and offers the
// receipt. Empty answers are sent as null; the server holds every rule (the model, the warranty, the files).
import { ITEMS_LEFT, WARRANTIES, findJobCustomer, findJobDevice, listCounterForms, listJobModels, printJobReceipt, receiveCounterForm, takeInJob } from '@radcore/lib-service/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { CheckboxesField, RadioField, SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { ApiError, callContract } from '../../../../lib/api-client.ts';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { PrintButtons } from '../../sales/print-buttons.tsx';
import { Rider } from '../../stock/units/[id]/rider.tsx';
import { PhotoPicker, SignaturePad } from './uploads.tsx';
import { MayNotSave } from '../../may-save.tsx';

type Found = z.output<typeof findJobCustomer.output>['customers'];
type Models = z.output<typeof listJobModels.output>;

const MESSAGES = Object.fromEntries(['warranty_override', 'rider_needed', 'not_a_model', 'type_from_model', 'buyer_has_party', 'company_profile_incomplete', 'not_ready',
  'upload_refused', 'wrong_file_kind', 'too_many_files'].map((code) => [code, t(`jobs.err.${code}` as MessageKey)]));

// A counter form the customer signed needs no customer signature at the desk (RAD-181).
const makeSchema = (customerSigned: boolean) => z.object({
  phone: z.string().regex(/^[6-9][0-9]{9}$/, t('jobs.intake.phone.err')),
  partyId: z.string(), name: z.string().trim(), email: z.string().trim(), pincode: z.string().trim(), city: z.string().trim(),
  itemId: z.string(), modelText: z.string().trim(), productTypeId: z.string(),
  serialNo: z.string().trim(), colour: z.string().trim(), issue: z.string().trim().min(1, t('jobs.intake.issue')), note: z.string().trim(),
  itemsLeft: z.array(z.enum(ITEMS_LEFT)),
  warranty: z.enum(WARRANTIES), warrantyReason: z.string().trim(),
  photoIds: z.array(z.string()), customerSignatureId: customerSigned ? z.string() : z.string().min(1, t('jobs.intake.sign.needed')),
  receiverSignatureId: z.string().min(1, t('jobs.intake.sign.needed')),
}).refine((v) => v.partyId !== '' || v.name !== '', { path: ['name'], message: t('jobs.intake.name.err') });
type Values = z.input<ReturnType<typeof makeSchema>>;
const BLANK: Values = { phone: '', partyId: '', name: '', email: '', pincode: '', city: '', itemId: '', modelText: '', productTypeId: '', serialNo: '', colour: '',
  issue: '', note: '', itemsLeft: [], warranty: 'non_warranty', warrantyReason: '', photoIds: [], customerSignatureId: '', receiverSignatureId: '' };
const orNull = (s: string) => (s === '' ? null : s);

/** The customer: the phone looked up, then one of those found chosen, or a new one's details. */
function CustomerStep() {
  const { control, getValues, setValue } = useFormContext<Values>();
  const partyId = useWatch({ control, name: 'partyId' });
  const find = useApiMutation(findJobCustomer);
  const [found, setFound] = useState<Found | null>(null);
  const [problem, setProblem] = useState('');
  const look = async () => {
    setProblem('');
    const phone = getValues('phone');
    if (!/^[6-9][0-9]{9}$/.test(phone)) { setProblem(t('jobs.intake.phone.err')); return; }
    try {
      const { customers } = await find.submit({ phone });
      setFound(customers);
      setValue('partyId', customers.length === 1 ? customers[0]?.id ?? '' : '');
    } catch {
      setProblem(t('jobs.err.offline'));
    }
  };
  return (
    <fieldset className="kit-fields">
      <legend>{t('jobs.intake.customer')}</legend>
      <div className="kit-search">
      <TextField name="phone" label={t('jobs.intake.phone')} hint={t('jobs.intake.phone.hint')} inputMode="numeric" autoComplete="off" maxLength={10}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void look(); } }} />
      <button type="button" className="kit-button" disabled={find.isPending} onClick={() => void look()}>{t('jobs.intake.find')}</button>
      </div>
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      {found === null ? null : found.length === 0 ? <p role="status">{t('jobs.intake.none')}</p> : (
        <RadioField name="partyId" label={t('jobs.intake.found')}
          options={[...found.map((c) => ({ value: c.id, label: c.name, detail: c.jobs.length === 0 ? undefined
            : `${t('jobs.intake.pastJobs', { n: String(c.jobs.length) })}: ${c.jobs.map((j) => t('jobs.intake.pastJob', { number: j.number ?? '', model: j.model,
              status: t(`jobs.status.${j.status}` as MessageKey) })).join('; ')}` })), { value: '', label: t('jobs.intake.new') }]} />
      )}
      {partyId !== '' ? null : (
        <>
          <TextField name="name" label={t('jobs.intake.name')} autoComplete="off" />
          <TextField name="email" label={t('jobs.intake.email')} type="email" autoComplete="off" />
          <TextField name="pincode" label={t('jobs.intake.pincode')} inputMode="numeric" autoComplete="off" maxLength={6} />
          <TextField name="city" label={t('jobs.intake.city')} autoComplete="off" />
        </>
      )}
    </fieldset>
  );
}

/** The device: a model of ours or one typed, its product type when the model has none, its serial and the warranty. */
function DeviceStep({ models }: { models: Models }) {
  const { control, getValues, setValue } = useFormContext<Values>();
  const [itemId, serialNo, warranty] = useWatch({ control, name: ['itemId', 'serialNo', 'warranty'] });
  const [worked, setWorked] = useState<{ warranty: Values['warranty']; line: string; riderFor: { id: string; key: string } | null } | null>(null);
  // Shown only while the serial and model are the ones it was looked up by.
  const asking = worked?.riderFor?.key === `${serialNo}|${itemId}` ? worked.riderFor.id : null;
  const model = models.items.find((m) => m.itemId === itemId);
  const typeKnown = model?.productTypeId != null;
  const [problem, setProblem] = useState('');
  const checked = useRef('');
  // Only the latest lookup's answer is applied: a slow earlier one must not overwrite it.
  const asked = useRef(0);
  const check = useCallback(async () => {
    checked.current = `${serialNo}|${getValues('itemId')}`;
    setProblem('');
    const mine = ++asked.current;
    let d;
    try {
      d = await callContract(findJobDevice, { ...(serialNo === '' ? {} : { serialNo }), ...(getValues('itemId') === '' ? {} : { itemId: getValues('itemId') }) });
    } catch (e) {
      if (mine === asked.current) setProblem(e instanceof ApiError ? e.envelope.message : t('jobs.err.offline'));
      return;
    }
    if (mine !== asked.current) return;
    const said = t(`jobs.warranty.${d.warranty}` as MessageKey);
    const riderFor = d.riderNeeded && d.unitId !== null ? { id: d.unitId, key: checked.current } : null;
    const line = riderFor !== null ? t('jobs.intake.riderNeeded') : d.soldOn === null ? t('jobs.intake.serial.notOurs', { warranty: said })
      : t('jobs.intake.serial.sold', { date: d.soldOn, warranty: said });
    setWorked({ warranty: d.warranty, line, riderFor });
    setValue('warranty', d.warranty);
    later(riderFor === null ? said : line);
  }, [serialNo, getValues, setValue]);
  // The warranty is worked out as the serial or model is given, so the reason box is there before anyone presses Check.
  useEffect(() => {
    if (serialNo === '' || checked.current === `${serialNo}|${itemId}`) return;
    const wait = setTimeout(() => void check(), 500);
    return () => clearTimeout(wait);
  }, [serialNo, itemId, check]);
  return (
    <fieldset className="kit-fields">
      <legend>{t('jobs.intake.device')}</legend>
      <SelectField name="itemId" label={t('jobs.intake.model')} placeholder={t('jobs.intake.model.other')}
        options={models.items.map((m) => ({ value: m.itemId, label: m.name }))} />
      {itemId === '' ? <TextField name="modelText" label={t('jobs.intake.modelText')} autoComplete="off" /> : null}
      {typeKnown ? null : (
        <SelectField name="productTypeId" label={t('jobs.intake.productType')} placeholder={t('jobs.intake.productType.pick')}
          options={models.types.map((x) => ({ value: x.id, label: x.name }))} />
      )}
      <div className="kit-search">
        <TextField name="serialNo" label={t('jobs.intake.serial')} autoComplete="off" />
        <button type="button" className="kit-button" onClick={() => void check()}>{t('jobs.intake.serial.check')}</button>
      </div>
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      {worked === null || (worked.riderFor !== null && asking === null) ? null : <p role="status">{worked.line}</p>}
      {asking === null ? null : <Rider key={asking} id={asking} forSerial={serialNo} franchise rider={null} onSaved={() => void check()} />}
      <TextField name="colour" label={t('jobs.intake.colour')} autoComplete="off" />
      <TextAreaField name="issue" label={t('jobs.intake.issue')} rows={3} />
      <TextAreaField name="note" label={t('jobs.intake.note')} rows={2} />
      <CheckboxesField name="itemsLeft" label={t('jobs.intake.left')} options={ITEMS_LEFT.map((v) => ({ value: v, label: t(`jobs.left.${v}` as MessageKey) }))} />
      <RadioField name="warranty" label={t('jobs.intake.warranty')} options={WARRANTIES.map((v) => ({ value: v, label: t(`jobs.warranty.${v}` as MessageKey) }))} />
      {(worked?.warranty ?? 'non_warranty') === warranty && asking === null ? null : (
        <TextField name="warrantyReason" label={t('jobs.intake.warrantyReason')} hint={t('jobs.intake.warrantyReason.hint')} autoComplete="off" />
      )}
    </fieldset>
  );
}

type CounterForm = z.output<typeof listCounterForms.output>['forms'][number];
/** What the customer wrote on the counter form, as the desk's form starts (the customer is still looked up by phone). */
const prefilled = (f: CounterForm): Values => ({ ...BLANK, phone: f.phone, name: f.name, email: f.email ?? '', pincode: f.pincode ?? '', city: f.city ?? '',
  itemId: f.itemId ?? '', modelText: f.modelText ?? '', productTypeId: f.productTypeId ?? '', serialNo: f.serialNo ?? '', colour: f.colour ?? '', issue: f.issue });

function Intake() {
  const { permissions } = useMe();
  const formId = useSearchParams().get('form');
  const may = permissions.includes('jobs:intake');
  const models = useApiQuery(listJobModels, {}, { enabled: may });
  const forms = useApiQuery(listCounterForms, {}, { enabled: may && formId !== null });
  const counterForm = formId === null ? undefined : forms.data?.forms.find((f) => f.id === formId);
  const gone = formId !== null && forms.data !== undefined && counterForm === undefined;
  const schema = useMemo(() => makeSchema(counterForm?.signed ?? false), [counterForm?.signed]);
  const save = useApiMutation(takeInJob);
  const receive = useApiMutation(receiveCounterForm, { invalidates: [listCounterForms] });
  const [done, setDone] = useState<{ id: string; number: string } | null>(null);
  // Starting another remounts the form, so nothing of the last one stays in it.
  const [round, setRound] = useState(0);
  if (!may) return <MayNotSave />;
  if (done !== null) {
    return (
      <>
        <h1>{t('jobs.intake.title')}</h1>
        <p role="status">{t('jobs.intake.done', { number: done.number })}</p>
        <div className="kit-actions">
          <PrintButtons contract={printJobReceipt} id={done.id} papers={['a4']} label={t('jobs.intake.print')} />
          {permissions.includes('jobs:read') ? <Link className="kit-button kit-button-primary" href={`/workshop/jobs/${done.id}`}>{t('jobs.intake.open')}</Link> : null}
          <button type="button" className="kit-button" onClick={() => { setDone(null); setRound((n) => n + 1); }}>{t('jobs.intake.another')}</button>
        </div>
      </>
    );
  }
  return (
    <>
      <h1 id="intake">{t('jobs.intake.title')}</h1>
      <p>{t('jobs.intake.intro')}</p>
      {counterForm === undefined ? null : (
        <p role="status">
          {t('counter.receive.banner', { reference: counterForm.reference })} {counterForm.signed ? t('counter.receive.signed') : ''}{' '}
          {counterForm.photos === 0 ? '' : t('counter.receive.photos', { n: String(counterForm.photos) })}
        </p>
      )}
      {gone ? <><p role="alert" className="kit-form-alert">{t('counter.receive.gone')}</p><Link className="kit-button" href="/workshop/counter">{t('counter.receive.back')}</Link></> : null}
      {gone ? null : models.data === undefined || (formId !== null && counterForm === undefined) ? <p role="status">{t('loading')}</p> : (
        <Form key={round} schema={schema} saved={false} messages={MESSAGES} defaultValues={counterForm === undefined ? BLANK : prefilled(counterForm)} aria-labelledby="intake"
          onSubmit={async (v) => {
            const newCustomer = v.partyId === '';
            const body = {
              partyId: orNull(v.partyId),
              customer: newCustomer ? { phone: v.phone, name: v.name, email: orNull(v.email), pincode: orNull(v.pincode), city: orNull(v.city) } : null,
              itemId: orNull(v.itemId), modelText: v.itemId === '' ? orNull(v.modelText) : null, productTypeId: orNull(v.productTypeId),
              serialNo: orNull(v.serialNo), colour: orNull(v.colour), issue: v.issue, note: orNull(v.note), itemsLeft: v.itemsLeft,
              warranty: v.warranty, warrantyReason: orNull(v.warrantyReason), photoIds: v.photoIds,
              customerSignatureId: v.customerSignatureId, receiverSignatureId: v.receiverSignatureId,
            };
            const result = counterForm === undefined ? await save.submit(body)
              : await receive.submit({ ...body, id: counterForm.id, customerSignatureId: counterForm.signed ? null : v.customerSignatureId });
            setDone(result);
            later(t('jobs.intake.done', { number: result.number }));
          }}>
          <CustomerStep />
          <DeviceStep models={models.data} />
          <PhotoPicker />
          <fieldset className="kit-fields">
            <legend>{t('jobs.intake.signatures')}</legend>
            {counterForm?.signed === true ? null : <SignaturePad name="customerSignatureId" label={t('jobs.intake.sign.customer')} />}
            <SignaturePad name="receiverSignatureId" label={t('jobs.intake.sign.receiver')} />
          </fieldset>
          <SubmitButton cancel={counterForm !== undefined ? '/workshop/counter' : permissions.includes('jobs:read') ? '/workshop/jobs' : '/'}>{t('jobs.intake.save')}</SubmitButton>
        </Form>
      )}
    </>
  );
}

/** useSearchParams needs a Suspense boundary on a page rendered per request. */
export default function IntakePage() {
  return <Suspense fallback={<p>{t('loading')}</p>}><Intake /></Suspense>;
}
