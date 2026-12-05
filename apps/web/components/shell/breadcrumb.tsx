'use client';
// Where the person is, as "Module › Page" (RAD-208), from the same menu table the sidebar reads. Home and the pages off
// every module show nothing.
import { usePathname } from 'next/navigation';
import { t } from '../../lib/i18n/index.ts';
import { areaOf, currentHref, pagesFor } from './nav.ts';
import { useMe } from './session-provider.tsx';

export function Breadcrumb() {
  const path = usePathname();
  const { permissions } = useMe();
  const area = areaOf(path);
  if (path === '/' || area === undefined || area.label === 'nav.home') return null;
  const pages = pagesFor(area, permissions);
  const page = pages.find((p) => p.href === currentHref(pages.map((x) => x.href), path));
  return (
    <nav className="shell-crumb" aria-label={t('find.breadcrumb')}>
      <ol>
        <li>{t(area.label)}</li>
        {page === undefined || page.label === area.label ? null : <li aria-current="page">{t(page.label)}</li>}
      </ol>
    </nav>
  );
}
