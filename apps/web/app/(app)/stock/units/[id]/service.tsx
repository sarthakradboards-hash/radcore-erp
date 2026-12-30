'use client';
// What the desk knows about a unit (RAD-273): who bought it, its warranty and its service jobs, read from lib-service. The API
// decides what the reader may see; a name it didn't send is never here. Links are drawn only for those who may open them.
import { formatDate, formatMoment } from '@radcore/lib-common';
import { getServiceUnit } from '@radcore/lib-service/contract';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { DataTable } from '../../../../../components/ui/table/data-table.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { wholeList } from '../../../admin/workshop/shared.ts';

type Unit = z.output<typeof getServiceUnit.output>;

function warrantyText({ status, until, why }: Unit['warranty']) {
  if (why !== null) return t(`stock.units.warranty.${why}`);
  if (until === null) return '';
  return t(status === 'warranty' ? 'stock.units.warranty.until' : 'stock.units.warranty.over', { date: formatDate(until) });
}

// `facts` is the page's own card: it sits beside "Sale and warranty" where there is room.
export function UnitService({ id, facts }: { id: string; facts: ReactNode }) {
  const { permissions } = useMe();
  const q = useApiQuery(getServiceUnit, { id });
  const d = q.data;
  if (q.error !== null) {
    return (
      <>
        {facts}
        <div role="alert" className="kit-form-alert">
          {t('stock.units.service.failed')} <button type="button" className="kit-button" onClick={() => void q.refetch()}>{t('error.retry')}</button>
        </div>
      </>
    );
  }
  if (d === undefined) return <>{facts}<p>{t('loading')}</p></>;
  const may = (perm: string, href: string, text: string) => (permissions.includes(perm) ? <Link href={href}>{text}</Link> : text);
  const { sale, warranty, jobs } = d;
  return (
    <>
      <div className="kit-split">
      {facts}
      <section className="kit-card" aria-labelledby="unit-sale">
        <h2 id="unit-sale" className="kit-card-title">{t('stock.units.sale')}</h2>
        <dl className="admin-facts">
          {sale === null ? null : (
            <>
              <dt>{t('stock.units.owner')}</dt>
              <dd>{sale.hidden ? t('stock.units.owner.hidden') : sale.customer === null ? '—' : may('parties:read', `/admin/parties/${sale.customer.id}`, sale.customer.name)}</dd>
              {sale.invoice === null ? null : <><dt>{t('stock.units.invoice')}</dt><dd>{may('sales:read', `/sales/invoices/${sale.invoice.id}`, sale.invoice.number)}</dd></>}
              {sale.delivery === null ? null : <><dt>{t('stock.units.delivery')}</dt><dd>{may('sales:read', `/sales/deliveries/${sale.delivery.id}`, sale.delivery.number)}</dd></>}
              <dt>{t('stock.units.soldOn')}</dt><dd>{sale.soldOn === null ? t('stock.units.notInvoiced') : formatDate(sale.soldOn)}</dd>
            </>
          )}
          <dt>{t('stock.units.warranty')}</dt><dd>{warrantyText(warranty)}</dd>
        </dl>
      </section>
      </div>
      {jobs === null ? null : jobs.length === 0 ? (
        <section className="kit-card" aria-labelledby="unit-jobs">
          <h2 id="unit-jobs" className="kit-card-title">{t('stock.units.jobs')}</h2>
          <p>{t('stock.units.jobs.none')}</p>
        </section>
      ) : (
        <section aria-labelledby="unit-jobs">
          <h2 id="unit-jobs" className="kit-card-title">{t('stock.units.jobs')}</h2>
          <DataTable plain main rowFilter={false} caption={t('stock.units.jobs')} rowKey={(j) => j.id} list={wholeList(q, (u) => u.jobs ?? [])} columns={[
            { id: 'number', header: t('stock.units.jobs.number'), cell: (j) => may('jobs:read', `/workshop/jobs/${j.id}`, j.number ?? '—') },
            { id: 'status', header: t('stock.units.jobs.stage'), cell: (j) => t(`jobs.status.${j.status}`) },
            { id: 'issue', header: t('stock.units.jobs.issue'), cell: (j) => j.issue },
            { id: 'received', header: t('stock.units.jobs.received'), cell: (j) => formatMoment(j.receivedAt) },
            { id: 'warranty', header: t('stock.units.jobs.warranty'), cell: (j) => t(`jobs.warranty.${j.warranty}`) },
          ]} />
        </section>
      )}
    </>
  );
}
