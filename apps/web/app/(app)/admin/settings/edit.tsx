'use client';
// Changing a setting (RAD-133 on RAD-132's contract): a value in the form its kind asks for, and why. The server checks
// the value (invalid_value lands on the field, value_refused says why in the form's alert) and who may (settings:write,
// which it grants only with the second factor); null puts the setting back to its default. A change takes effect from
// the next request, and what's already posted keeps what it decided (ADR-001 §8c).
import { listSettings, setSetting } from '@radcore/lib-platform/contract';
import { getPriceList, listPriceLists } from '@radcore/lib-sales/contract';
import { useController } from 'react-hook-form';
import { z } from 'zod';
import { Dialog } from '../../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../../components/ui/dialog/form-dialog.tsx';
import { ReasonDialog } from '../../../../components/ui/dialog/reason-dialog.tsx';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../components/ui/form/form.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { FailedNote } from '../../../../components/ui/page-state.tsx';
import { Picker } from '../../../../components/ui/picker/picker.tsx';
import { useApiMutation, useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { readFailure } from '../../../../lib/api/read-failure.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { asPrice, asWritten } from '../decimal.ts';
import { AccountForm } from './account.tsx';
import { MESSAGES } from '../shared.tsx';
import { isPlaceRecord, PlaceForm } from './places.tsx';
import { sent } from './sent.ts';
import { pickedSchema, useTyped } from './typed.ts';
import type { PriceList, Setting } from './types.ts';

const reason = setSetting.input.shape.reason;
const schema = z.object({ value: z.union([z.string(), z.boolean()]), reason });
const referenceSchema = pickedSchema({ list: z.custom<PriceList | null>(), reason }, (v) => v.list === null);

/** The value as the box starts: what's stored, written as a person would. */
function startValue(s: Setting): string | boolean {
  const v = s.value;
  if (s.input.kind === 'yes_no') return v === true;
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  if (s.input.kind === 'money') return asPrice(String(v));
  if (s.input.kind === 'percent') return asWritten(String(v));
  return String(v);
}

/** The default price list, chosen with the kit's Picker; places have their own form. */
function ReferenceForm({ setting, onSave }: { setting: Setting; onSave: (id: string | null, why: string) => Promise<unknown> }) {
  const id = typeof setting.value === 'string' ? setting.value : '';
  const current = useApiQuery(getPriceList, { id }, { enabled: id !== '' });
  // The box starts with the list in force, so a save that changes only the reason keeps it (RAD-277).
  if (id !== '' && current.data === undefined) {
    if (current.error === null) return <p role="status">{t('loading')}</p>;
    return readFailure(current.error).refused ? <p role="alert" className="kit-form-alert">{t('admin.settings.reference.cantChange')}</p>
      : <FailedNote error={current.error} retry={current.refetch} />;
  }
  return (
    <Form schema={referenceSchema} saved={false} messages={MESSAGES} defaultValues={{ list: current.data ?? null, typed: '', reason: '' }}
      onSubmit={({ list, reason: why }) => onSave(list === null ? null : list.id, why)}>
      <PriceListPicker label={setting.label} />
      <TextAreaField name="reason" label={t('admin.reason')} />
      <FormActions cancel={t('admin.cancel')} submit={t('admin.settings.save')} />
    </Form>
  );
}

/** The pick is the form's `list`, so leaving with one unsaved asks first. */
function PriceListPicker({ label }: { label: string }) {
  const { field } = useController<{ list: PriceList | null }, 'list'>({ name: 'list' });
  const typed = useTyped();
  const found = useApiSearch(listPriceLists, typed.query, { params: { filter: { status: 'active' } } });
  return (
    <Picker label={label} hint={t('admin.settings.reference.hint')} {...typed}
      options={found.items} loading={found.isFetching} error={found.error} value={field.value} onChange={field.onChange}
      optionKey={(l) => l.id} optionLabel={(l) => l.name} optionDetail={() => null} />
  );
}

export function EditSetting({ setting, onClose }: { setting: Setting | null; onClose: () => void }) {
  const save = useApiMutation(setSetting, { invalidates: [listSettings] });
  const saved = (name: string) => { onClose(); later(t('admin.settings.saved', { name })); };
  const input = setting?.input;
  return (
    <Dialog open={setting !== null} onOpenChange={(open) => { if (!open) onClose(); }}
      title={t('admin.settings.change.title', { name: setting?.label ?? '' })} description={t('admin.settings.change.body')}>
      {setting === null || input === undefined ? null : input.kind === 'reference' && isPlaceRecord(input.record) ? (
        <PlaceForm setting={setting} record={input.record} onSave={async (value, why) => { await save.submit({ key: setting.key, value, reason: why }); saved(setting.label); }} />
      ) : input.kind === 'reference' && input.record === 'account' ? (
        <AccountForm setting={setting} onSave={async (id, why) => { await save.submit({ key: setting.key, value: id, reason: why }); saved(setting.label); }} />
      ) : input.kind === 'reference' ? (
        <ReferenceForm setting={setting} onSave={async (id, why) => { await save.submit({ key: setting.key, value: id, reason: why }); saved(setting.label); }} />
      ) : (
        <Form schema={schema} saved={false} messages={MESSAGES} defaultValues={{ value: startValue(setting), reason: '' }}
          onSubmit={async (v) => { await save.submit({ key: setting.key, value: sent(setting, v.value), reason: v.reason }); saved(setting.label); }}>
          {input.kind === 'yes_no' ? <CheckboxField name="value" label={setting.label} hint={setting.description} />
            : input.kind === 'choice' ? (
              <SelectField name="value" label={setting.label} hint={setting.description} options={input.choices} placeholder={t('admin.settings.choose')} />
            ) : (
              <TextField name="value" label={setting.label} hint={setting.description} autoComplete="off"
                inputMode={input.kind === 'money' || input.kind === 'percent' ? 'decimal' : input.kind === 'integer' ? 'numeric' : 'text'} />
            )}
          <TextAreaField name="reason" label={t('admin.reason')} />
          <FormActions cancel={t('admin.cancel')} submit={t('admin.settings.save')} />
        </Form>
      )}
    </Dialog>
  );
}

/** Back to the default: the same save with null, and a reason. */
export function ResetSetting({ setting, onClose }: { setting: Setting | null; onClose: () => void }) {
  const save = useApiMutation(setSetting, { invalidates: [listSettings] });
  return (
    <ReasonDialog open={setting !== null} onOpenChange={(open) => { if (!open) onClose(); }} messages={MESSAGES}
      title={t('admin.settings.reset.title', { name: setting?.label ?? '' })} action={t('admin.settings.reset')}
      done={t('admin.settings.resetDone', { name: setting?.label ?? '' })}
      onConfirm={(why) => save.submit({ key: setting?.key ?? '', value: null, reason: why })} />
  );
}
