'use client';
// Where the person is, in the top bar (RAD-208): "Sales › Quotes", and a third crumb on a record or the New page.
// Built from the menu's own entries, so a screen names itself once. Home has none.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { t } from '../../lib/i18n/index.ts';
import { useCrumbText } from './crumb.ts';
import { areaOf, currentHref } from './nav.ts';

export function Breadcrumb() {
  const path = usePathname();
  const record = useCrumbText();
  const area = areaOf(path);
  if (area === undefined || area.label === 'nav.home') return null;
  const page = currentHref(area.pages.map((p) => p.href), path);
  const entry = area.pages.find((p) => p.href === page);
  // What is below the page: a record's id (Details), then perhaps `edit`, or `new`.
  const rest = page !== undefined && path !== page ? path.slice(page.length + 1).split('/').filter(Boolean) : [];
  const deeper = rest[0];
  const crumbs = [
    { text: t(area.label) },
    // A module of one page (the Dashboard) is named once.
    ...(entry === undefined || entry.label === area.label ? [] : [deeper === undefined ? { text: t(entry.label) } : { text: t(entry.label), href: entry.href }]),
    ...(deeper === undefined ? [] : [{ text: deeper === 'new' ? t('crumb.new') : deeper === 'board' ? t('crm.view.board') : record ?? t('crumb.detail') }]),
    ...(deeper !== undefined && deeper !== 'new' && rest[1] === 'edit' ? [{ text: t('crumb.edit') }] : []),
  ];
  return (
    <nav aria-label={t('crumb.label')} className="shell-crumbs">
      <ol>
        {crumbs.map((c, i) => (
          <li key={i} aria-current={i === crumbs.length - 1 ? 'page' : undefined}>
            {'href' in c ? <Link href={c.href}>{c.text}</Link> : c.text}
          </li>
        ))}
      </ol>
    </nav>
  );
}
