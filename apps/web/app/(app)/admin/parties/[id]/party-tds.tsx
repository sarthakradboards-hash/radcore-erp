'use client';
// A supplier's TDS terms (RAD-168 on RAD-158's getPartyTds and setPartyTds, ADR-009 §4): the section its lines take
// unless they name another, and whether its PAN is inoperative, so it's deducted at the no-PAN rate. tds:read sees them;
// parties:manage changes them, with a reason.
import { getPartyTds, listTdsSections, setPartyTds } from '@radcore/lib-accounts/contract';
import { useEffect, useId, useState } from 'react';
import { useFormContext } from 'react-hook-form';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { CheckboxField, SelectField, TextAreaField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { sectionLabel } from '../../../accounts/payments/payment-values.ts';
import { MESSAGES } from '../../shared.tsx';

const schema = z.object({ defaultSectionId: z.string(), panInoperative: z.boolean(), reason: setPartyTds.input.shape.reason })
  .transform((v) => ({ ...v, defaultSectionId: v.defaultSectionId === '' ? null : v.defaultSectionId }));
const TDS_MESSAGES = { ...MESSAGES, unknown_section: t('books.partyTds.err.unknown_section') };

/** The reason is each change's own, so it's emptied once that change is saved. */
function ClearReason({ saves }: { saves: number }) {
  const { resetField } = useFormContext();
  useEffect(() => { if (saves > 0) resetField('reason'); }, [saves, resetField]);
  return null;
}

export function PartyTds({ partyId }: { partyId: string }) {
  const { permissions } = useMe();
  const mayManage = permissions.includes('parties:manage');
  const terms = useApiQuery(getPartyTds, { id: partyId });
  const sections = useApiQuery(listTdsSections, {});
  const save = useApiMutation(setPartyTds, { invalidates: [getPartyTds] });
  const headingId = useId();
  const [saves, setSaves] = useState(0);
  const v = terms.data;
  const named = (id: string | null) => {
    const s = sections.data?.items.find((x) => x.id === id);
    return id === null ? t('books.partyTds.noSection') : s === undefined ? t('books.partyTds.unnamed') : sectionLabel(s);
  };
  return (
    <>
      <h2 id={headingId}>{t('books.partyTds.title')}</h2>
      {terms.error !== null || sections.error !== null ? <p role="alert" className="kit-form-alert">{t('books.partyTds.failed')}</p>
        : v === undefined || sections.data === undefined ? <p>{t('loading')}</p> : (
          <>
            <dl className="admin-facts" aria-label={t('books.partyTds.facts')}>
              <dt>{t('books.partyTds.section')}</dt><dd>{named(v.defaultSectionId)}</dd>
              <dt>{t('books.partyTds.pan')}</dt><dd>{t(v.panInoperative ? 'books.partyTds.pan.inoperative' : 'books.partyTds.pan.operative')}</dd>
            </dl>
            {!mayManage ? null : (
              // Drawn only once both reads are in, so it starts from what's saved. Not remounted by a save, which would drop
              // focus from its button (e2e-2 on #494).
              <Form key={partyId} aria-labelledby={headingId} schema={schema} messages={TDS_MESSAGES}
                saved={t('books.partyTds.saved')}
                defaultValues={{ defaultSectionId: v.defaultSectionId ?? '', panInoperative: v.panInoperative, reason: '' }}
                onSubmit={async (sent) => { await save.submit({ id: partyId, ...sent }); setSaves((n) => n + 1); }}>
                <ClearReason saves={saves} />
                <SelectField name="defaultSectionId" label={t('books.partyTds.section')} hint={t('books.partyTds.section.hint')}
                  options={[{ value: '', label: t('books.partyTds.noSection') }, ...sections.data.items.map((s) => ({ value: s.id, label: sectionLabel(s) }))]} />
                <CheckboxField name="panInoperative" label={t('books.partyTds.pan.field')} />
                <TextAreaField name="reason" label={t('admin.reason')} />
                <SubmitButton>{t('books.partyTds.save')}</SubmitButton>
              </Form>
            )}
          </>
        )}
    </>
  );
}
