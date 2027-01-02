'use client';
// Two records of one customer merged, and the merge undone (RAD-278 D-073): parties:manage, with a reason.
import { findParties, getParty, getPartyMerges, setPartyMerge } from '@radcore/lib-accounts/contract';
import { isMasked } from '@radcore/lib-common';
import { z } from 'zod';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { maskedLabel } from '../../../../../components/ui/masked.tsx';
import { TextAreaField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiSearch } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { PickedField } from '../../../sales/picked-field.tsx';
import { MESSAGES } from '../../shared.tsx';
import { partyStateName } from '../party-fields.tsx';

const into = z.string().min(1, t('admin.parties.merge.choose'));
const reason = setPartyMerge.input.shape.reason;

/** `undo`: this record is merged already. The dialog is drawn only while open. */
export function PartyMergeDialog({ id, name, undo, onOpenChange }: { id: string; name: string; undo: boolean; onOpenChange: (open: boolean) => void }) {
  const save = useApiMutation(setPartyMerge, { invalidates: [getParty, findParties, getPartyMerges] });
  // The record being merged is never offered as the one to keep.
  const useKept = (query: string) => {
    const found = useApiSearch(findParties, query, { params: { filter: { sellsTo: true, active: true } } });
    return { ...found, items: found.items.filter((p) => p.id !== id) };
  };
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
        // Two records of one customer often share a name: the state, GSTIN and phone (its last 4 where hidden) tell them apart.
        optionDetail={(p) => [partyStateName(p.stateCode), p.gstin, isMasked(p.phone) ? maskedLabel(p.phone) : p.phone].filter(Boolean).join(', ')} />}
      <TextAreaField name="reason" label={t('admin.reason')} />
    </FormDialog>
  );
}
