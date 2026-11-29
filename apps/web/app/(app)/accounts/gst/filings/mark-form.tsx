'use client';
// Marking a return filed on the portal (RAD-169 on RAD-156's markGstFiling), under gst:file. It locks the month, and
// for GSTR-3B posts the settlement; only an approved undo opens it again.
import { indiaDate } from '@radcore/lib-common';
import { listGstFilings, markGstFiling } from '@radcore/lib-accounts/contract';
import { useId, useRef, useState, useSyncExternalStore } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { announce } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { lastMonth } from '../gstr1/gstr1-rows.ts';
import { HEADS, MARK_MESSAGES, markSchema, newFiling, returnName, type MarkInput } from './filing-values.ts';

/** 3B's table 5.1, as the portal worked it out. */
function InterestAndFee() {
  const { control } = useFormContext<MarkInput>();
  if (useWatch({ control, name: 'return' }) !== 'gstr3b') return null;
  return (
    <>
      {(['interest', 'lateFee'] as const).map((part) => (
        <fieldset key={part} className="kit-field">
          <legend>{t(`gst.fil.${part}`)}</legend>
          <p className="kit-hint">{t('gst.fil.fee.hint')}</p>
          {HEADS.map((h) => <TextField key={h} name={`${part}.${h}`} label={t(`gst.r1.col.${h}`)} inputMode="decimal" autoComplete="off" />)}
        </fieldset>
      ))}
    </>
  );
}

const noSubscribe = () => () => {};

export function MarkForm() {
  // False in the server's HTML and while it hydrates. A pick made in that HTML is lost when the form takes over: React
  // Hook Form writes the default over a select (a select has no defaultValue, so it can't tell it was touched).
  const ready = useSyncExternalStore(noSubscribe, () => true, () => false);
  const headingId = useId();
  // The fresh form replaces the pressed button, so focus goes to the heading.
  const heading = useRef<HTMLHeadingElement>(null);
  const save = useApiMutation(markGstFiling, { invalidates: [listGstFilings] });
  const [made, setMade] = useState(0);
  const today = indiaDate(new Date());
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>{t('gst.fil.mark')}</h2>
      <p>{t('gst.fil.mark.warning')}</p>
      {!ready ? <p>{t('loading')}</p> : (
        <Form key={made} aria-labelledby={headingId} schema={markSchema} saved={false} messages={MARK_MESSAGES}
          defaultValues={newFiling(lastMonth(today), today)}
          onSubmit={async (v) => {
            await save.submit(v);
            setMade((n) => n + 1);
            setTimeout(() => { heading.current?.focus(); announce(t('gst.fil.marked', { return: returnName(v.return), month: v.month })); }, 0);
          }}>
          <SelectField name="return" label={t('gst.fil.return')}
            options={(['gstr1', 'gstr3b'] as const).map((r) => ({ value: r, label: returnName(r) }))} />
          <TextField name="month" label={t('gst.month')} hint={t('gst.month.hint')} type="month" />
          <TextField name="arn" label={t('gst.fil.arn')} hint={t('gst.fil.arn.hint')} autoComplete="off" />
          <TextField name="filedOn" label={t('gst.fil.filedOn')} type="date" />
          <InterestAndFee />
          <SubmitButton>{t('gst.fil.mark.submit')}</SubmitButton>
        </Form>
      )}
    </section>
  );
}
