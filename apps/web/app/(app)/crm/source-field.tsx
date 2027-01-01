// Which of the sources an admin added a lead came from (D-010): offered on the capture forms once there is one for the
// channel. Left unpicked, the server counts the channel's own.
import { getLeadLists } from '@radcore/lib-crm/contract';
import { useEffect } from 'react';
import { useFormContext } from 'react-hook-form';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { SelectField } from '../../../components/ui/form/fields.tsx';
import { useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';

export function SourceField({ channel }: { channel: 'manual' | 'walk_in' }) {
  const { setValue } = useFormContext<{ sourceId: string }>();
  // The lists are a lead reader's: someone who only captures isn't asked for them.
  const lists = useApiQuery(getLeadLists, {}, { enabled: useMe().permissions.includes('leads:read') });
  const sources = lists.data?.sources.filter((s) => s.channel === channel) ?? [];
  // A pick made for the other channel is not carried over.
  useEffect(() => setValue('sourceId', ''), [channel, setValue]);
  if (lists.error !== null) return <p role="status" className="kit-field-hint">{t('crm.capture.sourcePick.failed')}</p>;
  return sources.length === 0 ? null
    : <SelectField name="sourceId" label={t('crm.capture.sourcePick')} placeholder={t('crm.capture.sourcePick.none')} options={sources.map((s) => ({ value: s.id, label: s.name }))} />;
}
