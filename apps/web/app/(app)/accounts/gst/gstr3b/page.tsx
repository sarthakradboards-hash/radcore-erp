'use client';
// GSTR-3B for a month (RAD-169 on RAD-155's getGstr3b; ADR-010 §6, §7), under gst:returns. This screen files nothing.
// shortcut: the notice lists what the API doesn't count yet; remove each line as RAD-155 adds it.
import { getGstr3b } from '@radcore/lib-gst/contract';
import { Suspense } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { MonthForm, useReturnMonth } from '../return-month.tsx';
import { Gstr3bTables } from './gstr3b-tables.tsx';

function Gstr3b() {
  const month = useReturnMonth();
  const q = useApiQuery(getGstr3b, { month });
  return (
    <>
      <MonthForm month={month} />
      {q.error !== null ? (
        <div role="alert" className="kit-form-alert">
          {t('error.title')}{' '}
          <button type="button" className="kit-button" onClick={() => void q.refetch()}>{t('error.retry')}</button>
        </div>
      ) : q.data === undefined ? <p>{t('loading')}</p> : <Gstr3bTables r={q.data} />}
    </>
  );
}

export default function Gstr3bPage() {
  if (!useMe().permissions.includes('gst:returns')) return <><h1>{t('gst.r3b.title')}</h1><p>{t('gst.r1.cannot')}</p></>;
  return (
    <>
      <h1>{t('gst.r3b.title')}</h1>
      <p>{t('gst.r3b.intro')}</p>
      <p>{t('gst.r3b.notYet')}</p>
      <ul>
        <li>{t('gst.r3b.notYet.forward')}</li>
        <li>{t('gst.r3b.notYet.adjust')}</li>
        <li>{t('gst.r3b.notYet.composition')}</li>
        <li>{t('gst.r3b.notYet.interest')}</li>
      </ul>
      <Suspense fallback={<p>{t('loading')}</p>}><Gstr3b /></Suspense>
    </>
  );
}
