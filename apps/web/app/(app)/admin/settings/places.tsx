'use client';
// The settings that name places (RAD-277): the stored value stays the id, or ids with commas; the screen shows names and
// picks by name. A place that's switched off keeps its name.
import { setSetting } from '@radcore/lib-platform/contract';
import { listLocations } from '@radcore/lib-stock/contract';
import { useRef } from 'react';
import { useController } from 'react-hook-form';
import { z } from 'zod';
import { FormActions } from '../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField } from '../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../components/ui/form/form.tsx';
import { Picker } from '../../../../components/ui/picker/picker.tsx';
import { useApiList, useApiSearch } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { MESSAGES } from '../shared.tsx';
import { pickedSchema, useTyped } from './typed.ts';
import type { Setting } from './types.ts';

/** `place` is one of any kind, `service_bay` one of that kind, `places` several. */
export const isPlaceRecord = (record: string) => record === 'place' || record === 'places' || record === 'service_bay';
const idsOf = (value: unknown) => (typeof value === 'string' ? value.split(',').filter(Boolean) : []);

/** shortcut: names from the first 200 places, as the stock screens; a get-by-id is owed when a company has more. */
function usePlaceName() {
  const q = useApiList(listLocations, { filter: {} }, { limit: 200 });
  return (id: string) => q.items.find((l) => l.id === id)?.name
    ?? (q.error !== null ? t('admin.settings.places.hidden') : q.isPending ? t('loading') : t('admin.settings.record', { id }));
}

export function PlaceNames({ value }: { value: string }) {
  const name = usePlaceName();
  return idsOf(value).map(name).join(', ');
}

export function PlaceForm({ setting, record, onSave }: { setting: Setting; record: string; onSave: (value: string | null, why: string) => Promise<unknown> }) {
  // A single picker with a place chosen shows its name again once left, so only an empty one, or the list, can hide typing.
  const schema = pickedSchema({ ids: z.array(z.string()), reason: setSetting.input.shape.reason }, (v) => record === 'places' || v.ids.length === 0);
  return (
    <Form schema={schema} saved={false} messages={MESSAGES} defaultValues={{ ids: idsOf(setting.value), typed: '', reason: '' }}
      onSubmit={({ ids, reason }) => onSave(ids.length === 0 ? null : ids.join(','), reason)}>
      <p>{setting.description}</p>
      <Places label={setting.label} record={record} />
      <TextAreaField name="reason" label={t('admin.reason')} />
      <FormActions cancel={t('admin.cancel')} submit={t('admin.settings.save')} />
    </Form>
  );
}

/** The picks are the form's `ids`, so leaving with one unsaved asks first. */
function Places({ label, record }: { label: string; record: string }) {
  const many = record === 'places';
  const name = usePlaceName();
  const { field } = useController<{ ids: string[] }, 'ids'>({ name: 'ids' });
  const ids = field.value;
  const typed = useTyped();
  const box = useRef<HTMLInputElement>(null);
  const found = useApiSearch(listLocations, typed.query, { params: { filter: { status: 'active', ...(record === 'service_bay' ? { kind: record } : {}) } } });
  const [only] = ids;
  return (
    <>
      {ids.length > 0 ? (
        <ul className="admin-places" aria-label={t('admin.settings.places.chosen')}>
          {ids.map((id) => (
            <li key={id}>{name(id)}{' '}
              <button type="button" className="kit-button" aria-label={t('admin.settings.places.remove', { name: name(id) })}
                onClick={() => { field.onChange(ids.filter((x) => x !== id)); box.current?.focus(); }}>{t('admin.settings.places.removeShort')}</button>
            </li>
          ))}
        </ul>
      ) : null}
      <Picker<{ id: string; name: string; code: string }> label={label} hint={t('stock.place.hint')} {...typed} fieldRef={(el) => { box.current = el; }}
        options={found.items} loading={found.isFetching} error={found.error} value={many || only === undefined ? null : { id: only, name: name(only), code: '' }}
        onChange={(l) => field.onChange(!many ? [l.id] : ids.includes(l.id) ? ids : [...ids, l.id])}
        optionKey={(l) => l.id} optionLabel={(l) => l.name} optionDetail={(l) => l.code} />
    </>
  );
}
