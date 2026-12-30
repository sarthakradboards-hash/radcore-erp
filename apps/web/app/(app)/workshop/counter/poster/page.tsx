'use client';
// The counter poster (RAD-181): a QR code to the customer's form, to print and stand on the counter. Drawn in the browser by
// qrcode, shown as an <img> data: URL (as the enrolment QR is); the link is this site's own /counter.
import { HomeLink, PageState } from '../../../../../components/ui/page-state.tsx';
import Image from 'next/image';
import { useEffect, useState } from 'react';
import { qrDataUrl } from '../../../../../components/auth/enrolment-qr.tsx';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { t } from '../../../../../lib/i18n/index.ts';
import './poster.css';

export default function CounterPosterPage() {
  const may = useMe().permissions.includes('jobs:intake');
  const [poster, setPoster] = useState<{ link: string; src: string } | null>(null);
  useEffect(() => {
    const link = `${window.location.origin}/counter`;
    let current = true;
    void qrDataUrl(link).then((src) => { if (current) setPoster({ link, src }); });
    return () => { current = false; };
  }, []);
  if (!may) return <PageState title={t('counter.poster.title')} action={<HomeLink />}><p>{t('counter.staff.cannot')}</p></PageState>;
  return (
    <>
      <div className="poster-chrome">
        <h1>{t('counter.poster.title')}</h1>
        <p>{t('counter.poster.intro')}</p>
      </div>
      <button type="button" className="kit-button poster-chrome" onClick={() => window.print()}>{t('counter.poster.print')}</button>
      <section aria-labelledby="poster-h" className="counter-poster">
        <h2 id="poster-h">{t('counter.poster.heading')}</h2>
        {poster === null ? <div aria-busy="true" /> : <Image src={poster.src} alt={t('counter.poster.qrAlt')} width={320} height={320} unoptimized />}
        <p>{t('counter.poster.line')}</p>
        <p><code>{poster?.link}</code></p>
      </section>
    </>
  );
}
