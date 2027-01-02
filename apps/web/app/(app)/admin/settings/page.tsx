'use client';
// Settings (RAD-133 on RAD-132's contract, ADR-001 §8c): each one with what it does, its value now, its default, and who
// last changed it. settings:read sees them; settings:write (which the server grants only with the second factor) changes
// one with a reason, or puts it back to its default. No setting is dated: a change applies from the next request and
// never rewrites what's already posted, which the page says once, above the list.
import { ReadFailure } from '../../../../components/ui/page-state.tsx';
import { formatMoment } from '@radcore/lib-common';
import { listSettings } from '@radcore/lib-platform/contract';
import { useState } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { Menu } from '../../../../components/ui/dialog/menu.tsx';
import { Table } from '../../../../components/ui/table/table.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import type { Setting } from './types.ts';
import { EditSetting, ResetSetting } from './edit.tsx';
import { SettingValue } from './value.tsx';

const who = (p: Setting['changedBy']) => (p === null ? '' : p.displayName ?? t('admin.audit.unknown'));

export default function SettingsPage() {
  const mayWrite = useMe().permissions.includes('settings:write');
  const q = useApiQuery(listSettings, {});
  const [editing, setEditing] = useState<Setting | null>(null);
  const [resetting, setResetting] = useState<Setting | null>(null);
  const rows = q.data?.settings;

  if (q.error !== null) return <ReadFailure error={q.error} retry={q.refetch} />;
  if (rows === undefined) return <p>{t('loading')}</p>;

  return (
    <>
      <h1>{t('admin.settings.title')}</h1>
      <p>{t('admin.settings.intro')}</p>
      <Table stack caption={t('admin.settings.title')} rows={rows} rowKey={(s) => s.key} columns={[
        { header: t('admin.settings.col.setting'), cell: (s) => <div><strong>{s.label}</strong><br />{s.description}</div> },
        { header: t('admin.settings.col.value'), cell: (s) => <SettingValue input={s.input} value={s.value} /> },
        { header: t('admin.settings.col.default'), cell: (s) => <SettingValue input={s.input} value={s.default} /> },
        { header: t('admin.settings.col.changed'), cell: (s) => s.changed && s.changedAt !== null ? t('admin.settings.changedBy', { who: who(s.changedBy), when: formatMoment(s.changedAt) }) : t('admin.settings.neverChanged') },
        mayWrite && { header: t('admin.users.col.actions'), cell: (s) => (
          <>
            <Menu label={t('admin.users.col.actions')} name={t('admin.settings.actionsFor', { name: s.label })} items={[
              { label: t('admin.settings.change'), onSelect: () => setEditing(s) },
              { label: t('admin.settings.reset'), onSelect: () => setResetting(s), disabled: !s.changed },
            ]} />
          </>
        ) },
      ]} />
      <EditSetting setting={editing} onClose={() => setEditing(null)} />
      <ResetSetting setting={resetting} onClose={() => setResetting(null)} />
    </>
  );
}
