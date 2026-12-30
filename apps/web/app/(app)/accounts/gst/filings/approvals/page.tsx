'use client';
// Undo approvals for filed returns (RAD-169 on RAD-156's `gst-filing-undo` approval routes, RAD-38; D-06): requests
// oldest first, for someone other than the asker holding books:unlock. A request shows what approving does, read from its
// version, and approves exactly that version or rejects it with a reason. The server refuses the rest.
import { formatMoment } from '@radcore/lib-common';
import { useState } from 'react';
import { useMe } from '../../../../../../components/shell/session-provider.tsx';
import { DataTable, type Column } from '../../../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { listPending, type Pending, who, Review } from './review.tsx';

export default function FilingUndoApprovalsPage() {
  const mayDecide = useMe().permissions.includes('books:unlock');
  const list = useApiList(listPending, { filter: {} }, { enabled: mayDecide });
  const [open, setOpen] = useState<Pending | null>(null);
  const columns: Column<Pending>[] = [
    { id: 'when', header: t('books.unlocks.col.when'), cell: (r) => formatMoment(r.requestedAt) },
    { id: 'who', header: t('books.unlocks.col.who'), cell: (r) => who(r.requestedBy) },
    { id: 'review', header: t('books.unlocks.col.actions'), cell: (r) => (
      <button type="button" className="kit-button" aria-pressed={open?.id === r.id} onClick={() => setOpen(r)}
        // Numbered, since two requests by one person in one minute would otherwise share a name.
        aria-label={t('books.unlocks.review.for', { n: String(list.items.findIndex((x) => x.id === r.id) + 1), who: who(r.requestedBy),
          when: formatMoment(r.requestedAt) })}>{t('books.unlocks.review')}</button>
    ) },
  ];
  return (
    <>
      <h1>{t('gst.fil.approvals.title')}</h1>
      <p>{t('gst.fil.approvals.intro')}</p>
      {!mayDecide ? <p>{t('gst.fil.approvals.cannot')}</p> : (
        <>
          <DataTable caption={t('gst.fil.approvals.title')} columns={columns} rowKey={(r) => r.id} list={list} empty={t('gst.fil.approvals.empty')} />
          {open === null ? null : <Review key={open.id} request={open} />}
        </>
      )}
    </>
  );
}
