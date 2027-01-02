'use client';
// The frame every signed-in screen lives in (M1-40, laid out as RAD-220): a skip link; a sticky top bar with the app grid
// button, the app's name and its menus (as the person's permissions allow, RC-151), then search, company, bell, who is
// signed in and the profile menu (RAD-55, RAD-207); the breadcrumb; and the screen itself as <main>.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { t, type MessageKey } from '../../lib/i18n/index.ts';
import { Wordmark } from '../brand/wordmark.tsx';
import { Menu } from '../ui/dialog/menu.tsx';
import { moved } from '../ui/page-router.ts';
import { Bell } from './bell.tsx';
import { Breadcrumb } from './breadcrumb.tsx';
import { Search } from './search.tsx';
import { ProfileMenu } from './profile-menu.tsx';
import { JobAlarm } from './job-alarm.tsx';
import { areaOf, currentHref, menuFor, pagesFor, type NavPage } from './nav.ts';
import { useMe } from './session-provider.tsx';

export function Shell({ children }: { children: ReactNode }) {
  const me = useMe();
  // The bar is taller than its minimum when the menus wrap; scroll-padding (globals.css) must clear what it really is.
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = bar.current;
    if (el === null) return;
    const watch = new ResizeObserver(() => document.documentElement.style.setProperty('--shell-header-now', `${el.offsetHeight}px`));
    watch.observe(el);
    return () => { watch.disconnect(); document.documentElement.style.removeProperty('--shell-header-now'); };
  }, []);
  const path = usePathname();
  useLayoutEffect(() => { moved(); }, [path]);
  const area = areaOf(path);
  // Off Home and off every app the person may use (/account/sessions), the bar holds the grid button alone.
  const app = area !== undefined && area.label !== 'nav.home' && menuFor([area], me.permissions).length > 0 ? area : undefined;
  const pages = app === undefined ? [] : pagesFor(app, me.permissions);
  const current = currentHref(pages.map((p) => p.href), path);
  const item = (p: NavPage) => ({ label: t(p.label), href: p.href, current: p.href === current });
  // Pages in menu order; a dropdown takes the place of its first page, but for More.
  const groups = new Map<MessageKey, NavPage[]>();
  for (const p of pages) groups.set(p.menu ?? p.label, [...(groups.get(p.menu ?? p.label) ?? []), p]);
  // More is the bar's last menu, wherever its first page sits in the list.
  const more = groups.get('menu.more');
  if (more !== undefined && groups.delete('menu.more')) groups.set('menu.more', more);
  return (
    <div className="shell">
      <a className="skip-link" href="#main">{t('shell.skip')}</a>
      <header ref={bar} className="shell-header">
        <nav aria-label={t('shell.menu')} className="shell-nav">
          <Link className="shell-apps" href="/" aria-current={path === '/' ? 'page' : undefined}>
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="20" height="20">
              <path d="M3 3h5v5H3z M10 3h5v5h-5z M17 3h4v5h-4z M3 10h5v5H3z M10 10h5v5h-5z M17 10h4v5h-4z M3 17h5v4H3z M10 17h5v4h-5z M17 17h4v4h-4z" />
            </svg>
            <span className="visually-hidden">{t('nav.home')}</span>
          </Link>
          {/* Approvals gathers every app's, so it belongs to none: the bar still says where you are (RAD-277). */}
          {path === '/approvals' ? <span className="shell-app">{t('approvals.title')}</span> : null}
          {app === undefined ? null : (
            <>
              <span className="shell-app">{t(app.label)}</span>
              {/* The same pages twice: links and dropdowns, and on a narrow screen one Menu button (e2e on #232). CSS shows
                  one; the other is display: none, so it isn't announced. */}
              <ul className="shell-app-menus">
                {[...groups].map(([key, own]) => (
                  <li key={key}>
                    {own[0]!.menu === undefined
                      ? <Link href={own[0]!.href} aria-current={own[0]!.href === current ? 'page' : undefined}>{t(key)}</Link>
                      : <Menu label={t(key)} className="shell-app-menu" current={own.some((p) => p.href === current)} items={own.map(item)} />}
                  </li>
                ))}
              </ul>
              <div className="shell-menu-button"><Menu label={t('shell.menuButton')} items={[...groups].flatMap(([key, own]) =>
                own.map((p) => ({ ...item(p), ...(p.menu === undefined ? {} : { group: t(key) }) })))} /></div>
            </>
          )}
        </nav>
        <Search />
        <div className="shell-user">
          <Wordmark className="shell-company shell-wordmark" label={t('shell.brand')} />
          <Bell />
          <p className="shell-user-name">{t('shell.signedInAs', { name: me.user.displayName })}</p>
          <ProfileMenu />
        </div>
      </header>
      <main id="main" tabIndex={-1}><Breadcrumb />{children}<JobAlarm /></main>
    </div>
  );
}
