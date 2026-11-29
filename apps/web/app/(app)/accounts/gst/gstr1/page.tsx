'use client';
// GSTR-1 for a month (RAD-169 on RAD-154's getGstr1; ADR-010 §3), under gst:returns. The month is in the address
// (?month=YYYY-MM) and starts on last month. The tables are the server's, built from the month's posted documents; this
// screen files nothing and adds nothing up. The portal file (RAD-163) is downloaded from here.
import { getGstr1 } from '@radcore/lib-gst/contract';
import { Suspense } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { Loaded } from '../../reports/report-frame.tsx';
import { MonthForm, useReturnMonth } from '../return-month.tsx';
import { Gstr1Tables } from './gstr1-tables.tsx';
import { PortalFile } from './portal-file.tsx';

function Gstr1() {
  const month = useReturnMonth();
  const q = useApiQuery(getGstr1, { month });
  return (
    <>
      <MonthForm month={month} />
      {/* A new month drops the last one's refusal. */}
      <PortalFile key={month} month={month} />
      <Loaded q={q}>{(r) => <Gstr1Tables r={r} />}</Loaded>
    </>
  );
}

export default function Gstr1Page() {
  const may = useMe().permissions.includes('gst:returns');
  return (
    <>
      <h1>{t('gst.r1.title')}</h1>
      <p>{t('gst.r1.intro')}</p>
      {may ? <Suspense fallback={<p>{t('loading')}</p>}><Gstr1 /></Suspense> : <p>{t('gst.r1.cannot')}</p>}
    </>
  );
}
