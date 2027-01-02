'use client';
// What a price-list version changes against the version in force now (RAD-98's getPriceListChanges): shown to the
// person drafting it and, beside the approval's hash, to the person approving it, so nobody approves blind (RC-037).
// Every item whose rate differs, by SKU: new (not priced in force), taken out (no proposed rate), or changed.
import { FailedNote } from '../../../../components/ui/page-state.tsx';
import { getPriceListChanges } from '@radcore/lib-sales/contract';
import { Table } from '../../../../components/ui/table/table.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { formatRate } from '@radcore/lib-common';

/** `failed`: what to say when they can't be read; the approver's screen says what that stops. */
export function PriceChanges({ versionId, failed }: { versionId: string; failed?: string }) {
  const q = useApiQuery(getPriceListChanges, { id: versionId });
  const c = q.data;
  // The approver's screen words its own failure; anywhere else says what happened to the read.
  if (q.error !== null) return failed === undefined ? <FailedNote error={q.error} retry={q.refetch} /> : <p role="alert" className="kit-form-alert">{failed}</p>;
  if (c === undefined) return <p>{t('loading')}</p>;
  const taxMoved = c.inForce !== null && c.inForce.taxInclusive !== c.taxInclusive;
  return (
    <>
      <p>
        {t(c.taxInclusive ? 'admin.prices.changes.taxIn' : 'admin.prices.changes.taxOut')}
        {taxMoved ? ` ${t('admin.prices.changes.taxMoved')}` : ''}
      </p>
      {c.changes.length === 0 ? <p>{t('admin.prices.changes.none')}</p> : (
        <Table caption={t('admin.prices.changes.caption', { n: String(c.changes.length), name: c.name })} rows={c.changes} rowKey={(r) => r.itemId} stack columns={[
          { header: t('admin.items.sku'), cell: (r) => r.sku },
          { header: t('admin.items.name'), cell: (r) => r.name },
          { header: t('admin.items.unit'), cell: (r) => r.unit },
          { header: t('admin.prices.changes.inForce'), numeric: true, cell: (r) => r.inForce === null ? '—' : formatRate(r.inForce) },
          { header: t('admin.prices.changes.proposed'), numeric: true, cell: (r) => r.proposed === null ? '—' : formatRate(r.proposed) },
          { header: t('admin.prices.changes.what'), cell: (r) => t(r.inForce === null ? 'admin.prices.changes.new' : r.proposed === null ? 'admin.prices.changes.out' : 'admin.prices.changes.changed') },
        ]} />
      )}
    </>
  );
}
