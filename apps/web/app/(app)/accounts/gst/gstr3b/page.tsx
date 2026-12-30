'use client';
// GSTR-3B for a month (RAD-169 on RAD-155's getGstr3b; ADR-010 §6, §7), under gst:returns. This screen files nothing.
// shortcut: the notice lists what the API doesn't count yet; remove each line as RAD-155 adds it.
import { HomeLink, PageState } from '../../../../../components/ui/page-state.tsx';
import { getGstr3b } from '@radcore/lib-gst/contract';
import { Suspense } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { Loaded } from '../../reports/report-frame.tsx';
import { MonthForm, useReturnMonth } from '../return-month.tsx';
import { Adjustments } from './adjustments.tsx';
import { Gstr3bTables } from './gstr3b-tables.tsx';
import { UnpaidCredit } from './unpaid-credit.tsx';

function Gstr3b() {
  const month = useReturnMonth();
  const q = useApiQuery(getGstr3b, { month });
  return (
    <>
      <MonthForm month={month} />
      <Loaded q={q}>{(r) => <Gstr3bTables r={r} />}</Loaded>
      {/* A new month drops what was typed for the last one. */}
      <Adjustments key={month} month={month} />
    </>
  );
}

export default function Gstr3bPage() {
  if (!useMe().permissions.includes('gst:returns')) return <PageState title={t('gst.r3b.title')} action={<HomeLink />}><p>{t('gst.r1.cannot')}</p></PageState>;
  return (
    <>
      <h1>{t('gst.r3b.title')}</h1>
      <p>{t('gst.r3b.intro')}</p>
      <p>{t('gst.r3b.notYet')}</p>
      <ul>
        <li>{t('gst.r3b.notYet.forward')}</li>
        <li>{t('gst.r3b.notYet.composition')}</li>
        <li>{t('gst.r3b.notYet.interest')}</li>
      </ul>
      <Suspense fallback={<p>{t('loading')}</p>}><Gstr3b /></Suspense>
      <UnpaidCredit />
    </>
  );
}
