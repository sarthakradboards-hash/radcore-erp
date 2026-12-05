'use client';
// The frame every signed-in screen lives in (M1-40): a skip link, a left sidebar with Home and the pages of the module
// the screen is in, as the person's permissions allow (RC-151; RAD-176: Home's tiles move between modules), a sticky
// top bar with the bell, who is signed in and the profile menu (theme, own pages, Sign out; RAD-55, RAD-207), and the
// screen itself as <main>.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { t, type MessageKey } from '../../lib/i18n/index.ts';
import { Wordmark } from '../brand/wordmark.tsx';
import { Menu } from '../ui/dialog/menu.tsx';
import { Bell } from './bell.tsx';
import { Breadcrumb } from './breadcrumb.tsx';
import { Search } from './search.tsx';
import { ProfileMenu } from './profile-menu.tsx';
import { JobAlarm } from './job-alarm.tsx';
import { areaOf, currentHref, menuFor, NAV, pagesFor } from './nav.ts';
import { useMe } from './session-provider.tsx';

/** One line icon per menu entry, drawn on a 24-unit grid in the text colour; an entry with none shows its name alone. */
const ICONS: Readonly<Partial<Record<MessageKey, string>>> = {
  'nav.home': 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  'nav.dashboard': 'M4 20V12 M10 20V5 M16 20v-8 M22 20H2',
  'nav.sales': 'M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6 M9 12h6',
  'nav.crm': 'M12 8a3 3 0 1 1-6 0a3 3 0 1 1 6 0 M3 20c0-3 3-5 6-5s6 2 6 5 M16 4a3 3 0 0 1 0 6 M18 15c2 1 3 3 3 5',
  'nav.purchases': 'M3 6h11v10H3z M14 10h4l3 3v3h-7 M9 18a2 2 0 1 1-4 0a2 2 0 1 1 4 0 M19 18a2 2 0 1 1-4 0a2 2 0 1 1 4 0',
  'nav.stock': 'M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10',
  'nav.accounts': 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z M5 17a3 3 0 0 1 3-3h11',
  'nav.admin': 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  'nav.workshop': 'M14 6l4 4-9 9H5v-4z M13 7l4 4',
  'nav.masters': 'M4 5h16v4H4z M4 11h16v4H4z M4 17h16v3H4z M7 7h1 M7 13h1',
  'nav.gst': 'M6 3h12v18l-3-2-3 2-3-2-3 2z M9 14l6-6 M9.5 8.5h.01 M14.5 13.5h.01',
};

function NavIcon({ label }: { label: MessageKey }) {
  const d = ICONS[label];
  if (d === undefined) return null;
  return (
    <svg className="shell-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="20" height="20">
      <path d={d} />
    </svg>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const me = useMe();
  const path = usePathname();
  const area = areaOf(path);
  // Off Home and off every module the person may use (/account/sessions), the sidebar holds Home alone.
  const mod = area !== undefined && area.label !== 'nav.home' && menuFor([area], me.permissions).length > 0 ? area : undefined;
  const pages = mod === undefined ? [] : pagesFor(mod, me.permissions);
  const current = path === '/' ? '/' : currentHref(pages.map((p) => p.href), path);
  const links = [{ href: '/', label: 'nav.home' as const }, ...pages].map((p) => ({ ...p, current: p.href === current }));
  // The sidebar lists every module the person may use (RAD-207). The one they are in is open, the rest fold; the person's own
  // folding wins. shortcut: neither the folds nor the icons-only choice are remembered between visits, when someone asks.
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const [narrow, setNarrow] = useState(false);
  const entries = NAV.map((item) => ({ item, pages: pagesFor(item, me.permissions) })).filter((e) => e.pages.length > 0);
  const label = (text: string) => <span className={narrow ? 'visually-hidden' : undefined}>{text}</span>;
  const link = (p: { href: string; label: MessageKey }, here: boolean) => (
    <Link href={p.href} aria-current={here ? 'page' : undefined}><NavIcon label={p.label} />{label(t(p.label))}</Link>
  );
  return (
    <div className="shell" data-narrow={narrow}>
      <a className="skip-link" href="#main">{t('shell.skip')}</a>
      {/* The menu lives in the left sidebar (RAD-176). The same links twice: the sidebar's list, and at phone width one
          Menu button in its place, so every entry is a tap away (e2e on #232). CSS shows one; the other is display: none,
          so it isn't announced. */}
      <div className="shell-side">
        {/* Named by its visible word, so speech users can say what they see (WCAG 2.5.3); the R badge is decoration. */}
        <Link className="shell-brand" href="/">
          <Wordmark className="shell-wordmark" label={t('shell.brand')} />
        </Link>
        <nav aria-label={t('shell.menu')}>
          <ul className="shell-menu-list">
            <li>{link({ href: '/', label: 'nav.home' }, path === '/')}</li>
            {entries.filter((e) => e.item.label !== 'nav.home').map(({ item, pages: own }) => {
              // A module with one page is a plain link.
              if (own.length === 1) return <li key={item.label}>{link({ href: own[0]!.href, label: item.label }, item === mod)}</li>;
              // Icons only: the module's icon opens a menu of all its pages, so none is out of reach (e2e-2 on #652).
              if (narrow) {
                return (
                  <li key={item.label}>
                    <Menu label={t(item.label)} className="shell-rail-menu" current={item === mod} icon={<NavIcon label={item.label} />}
                      items={own.map((p) => ({ label: t(p.label), href: p.href, current: item === mod && p.href === current }))} />
                  </li>
                );
              }
              const open = folds[item.label] ?? item === mod;
              const here = item === mod ? current : undefined;
              return (
                <li key={item.label}>
                  <button type="button" className="shell-fold" aria-expanded={open} onClick={() => setFolds({ ...folds, [item.label]: !open })}>
                    <NavIcon label={item.label} />{t(item.label)}<span aria-hidden="true" className="shell-fold-mark">{open ? '▾' : '▸'}</span>
                  </button>
                  {open ? (
                    <ul aria-label={t('shell.modulePages', { module: t(item.label) })} className="shell-pages">
                      {own.map((p) => <li key={p.href}><Link href={p.href} aria-current={p.href === here ? 'page' : undefined}>{t(p.label)}</Link></li>)}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <button type="button" className="shell-narrow" onClick={() => setNarrow(!narrow)}>
            {narrow ? '»' : '«'}<span className={narrow ? 'visually-hidden' : undefined}>{t(narrow ? 'shell.expand' : 'shell.collapse')}</span>
          </button>
          <div className="shell-menu-button">
            <Menu label={t('shell.menuButton')}
              items={links.map((link) => ({ label: t(link.label), href: link.href, current: link.current }))} />
          </div>
        </nav>
      </div>
      <header className="shell-header">
        <Breadcrumb />
        <Search />
        <div className="shell-user">
          <Bell />
          <p className="shell-user-name">{t('shell.signedInAs', { name: me.user.displayName })}</p>
          <ProfileMenu />
        </div>
      </header>
      <main id="main" tabIndex={-1}><JobAlarm />{children}</main>
    </div>
  );
}
