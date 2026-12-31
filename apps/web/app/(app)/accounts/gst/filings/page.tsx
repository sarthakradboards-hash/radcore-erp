'use client';
// The returns marked filed (RAD-169 on RAD-156's routes; ADR-009 §5), under gst:returns: newest month first, the undone
// ones too. Under gst:file, marking one filed and asking to undo one; someone else holding books:unlock decides an undo.
import { formatDate, formatMoment } from '@radcore/lib-common';
import { askFilingUndo, listGstFilings } from '@radcore/lib-accounts/contract';
import { useRef, useState } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { ReasonDialog } from '../../../../../components/ui/dialog/reason-dialog.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { returnName, UNDO_MESSAGES, type Filing } from './filing-values.ts';
import { MarkForm } from './mark-form.tsx';
import { monthText } from '../../../../../lib/month.ts';

export default function GstFilingsPage() {
  const { permissions } = useMe();
  const mayRead = permissions.includes('gst:returns');
  const mayFile = permissions.includes('gst:file');
  const list = useApiList(listGstFilings, { filter: {} }, { enabled: mayRead });
  const undo = useApiMutation(askFilingUndo, { invalidates: [listGstFilings] });
  const [undoing, setUndoing] = useState<Filing | null>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const name = (f: Filing) => ({ return: returnName(f.return), month: monthText(f.month) });
  const columns: Column<Filing>[] = [
    { id: 'month', header: t('gst.month'), cell: (f) => monthText(f.month) },
    { id: 'return', header: t('gst.fil.return'), cell: (f) => returnName(f.return) },
    { id: 'arn', header: t('gst.fil.arn'), cell: (f) => f.arn },
    { id: 'filedOn', header: t('gst.fil.filedOn'), cell: (f) => formatDate(f.filedOn) },
    { id: 'marked', header: t('gst.fil.col.marked'), cell: (f) => t('gst.fil.markedBy',
      { who: f.markedBy.displayName ?? t('books.period.someone'), when: formatMoment(f.markedAt) }) },
    { id: 'status', header: t('gst.pay.col.status'), cell: (f) => t(f.undone ? 'gst.fil.status.undone' : 'gst.fil.status.filed') },
    ...(mayFile ? [{ id: 'actions', header: t('admin.users.col.actions'), cell: (f: Filing) => (f.undone ? null : (
      // Only the latest of its return can be undone; the server says so.
      <button type="button" className="kit-button" aria-label={t('gst.fil.undo.open', name(f))}
        onClick={() => setUndoing(f)}>{t('gst.fil.undo')}</button>
    )) }] : []),
  ];
  return (
    <>
      <h1>{t('gst.fil.title')}</h1>
      <p>{t('gst.fil.intro')}</p>
      {!mayRead ? <p>{t('gst.r1.cannot')}</p> : (
        <>
          {mayFile ? <MarkForm /> : null}
          <h2 ref={listHeading} tabIndex={-1}>{t('gst.fil.list')}</h2>
          <DataTable caption={t('gst.fil.list')} columns={columns} rowKey={(f) => f.id} list={list} empty={t('gst.fil.empty')} />
          {undoing === null ? null : (
            <ReasonDialog open onOpenChange={(open) => { if (!open) setUndoing(null); }} messages={UNDO_MESSAGES}
              title={t('gst.fil.undo.title', name(undoing))} description={t('gst.fil.undo.body')}
              action={t('gst.fil.undo.submit')} done={t('gst.fil.undo.asked')}
              onConfirm={async (reason) => { await undo.submit({ id: undoing.id, reason }); setTimeout(() => listHeading.current?.focus(), 0); }} />
          )}
        </>
      )}
    </>
  );
}
