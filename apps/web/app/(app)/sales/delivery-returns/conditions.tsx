'use client';
// The state each returned unit is in (D-059), asked for on a delivery return and a goods-back credit note alike: a choice
// for each ticked serial, none made for the person.
import { UNIT_CONDITIONS } from '@radcore/lib-common';
import { useWatch } from 'react-hook-form';
import { SelectField } from '../../../../components/ui/form/fields.tsx';
import { t } from '../../../../lib/i18n/index.ts';
import { type Said } from './condition-values.ts';

/** The choices under a line's serials; `name` is the line's list of them. */
export function Conditions({ name }: { name: `lines.${number}.conditions` }) {
  const said = useWatch<Record<string, Said[]>>({ name }) as Said[] | undefined;
  return (said ?? []).map((c, i) => (
    <SelectField key={c.serialNo} name={`${name}.${i}.condition`} required placeholder={t('sales.return.condition.choose')}
      label={t('sales.return.condition', { serial: c.serialNo })}
      options={UNIT_CONDITIONS.map((value) => ({ value, label: t(`stock.adjustment.condition.${value}`) }))} />
  ));
}
