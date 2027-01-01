'use client';
// Two records of one customer merged, and the merge undone (RAD-278 D-073): parties:manage, with a reason.
import { findParties, getParty, getPartyMerges, setPartyMerge } from '@radcore/lib-accounts/contract';
import { z } from 'zod';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiSearch } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { PickedField } from '../../../sales/picked-field.tsx';
import { MESSAGES } from '../../shared.tsx';

const into = setPartyMerge.input.shape.into.unwrap();
const reason = setPartyMerge.input.shape.reason;
const useKept = (query: string) => useApiSearch(findParties, query, { params: { filter: { sellsTo: true, active: true } } });

/** `undo`: this record is merged already. The dialog is drawn only while open. */
export function PartyMergeDialog({ id, name, undo, onOpenChange }: { id: string; name: string; undo: boolean; onOpenChange: (open: boolean) => void }) {
  const save = useApiMutation(setPartyMerge, { invalidates: [getParty, findParties, getPartyMerges] });
  return (
    <FormDialog onOpenChange={onOpenChange} messages={MESSAGES} cancel={t('admin.cancel')}
      title={t(undo ? 'admin.parties.unmerge.title' : 'admin.parties.merge.title', { name })}
      description={t(undo ? 'admin.parties.unmerge.body' : 'admin.parties.merge.body', { name })}
      action={t(undo ? 'admin.parties.unmerge' : 'admin.parties.merge.action')}
      schema={z.object(undo ? { reason } : { into, reason })} defaultValues={{ reason: '', ...(undo ? {} : { into: '' }) }}
      onSubmit={async (v) => {
        await save.submit({ id, into: 'into' in v ? String(v.into) : null, reason: v.reason });
        onOpenChange(false);
        later(t(undo ? 'admin.parties.unmerged' : 'admin.parties.merged', { name }));
      }}>
      {undo ? null : <PickedField name="into" label={t('admin.parties.merge.into')} initial={null} useSearch={useKept} optionLabel={(p) => p.name}
        optionDetail={(p) => [p.gstin, typeof p.phone === 'string' ? p.phone : null].filter(Boolean).join(', ') || null} />}
      <TextAreaField name="reason" label={t('admin.reason')} />
    </FormDialog>
  );
}
