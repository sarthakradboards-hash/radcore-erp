'use client';
// The Home launcher (RAD-176): one tile per area of the main menu that this person may open, so a tile they can't use is
// never shown, and each opens on the first page they may open, as the menu does (RC-151). A new module adds its menu
// entry in nav.ts (and a drawing in module-icons.tsx); the grid needs no change.
import Link from 'next/link';
import { ModuleIcon } from '../../components/shell/module-icons.tsx';
import { menuFor, NAV } from '../../components/shell/nav.ts';
import { useMe } from '../../components/shell/session-provider.tsx';
import { t } from '../../lib/i18n/index.ts';
import { HomeNumbers } from './home-numbers.tsx';
import { Waiting } from './waiting.tsx';

export function Launcher() {
  const { permissions } = useMe();
  const tiles = menuFor(NAV, permissions).filter((entry) => entry.href !== '/');
  return (
    <div className="launcher">
      <h1>{t('nav.home')}</h1>
      <p className="launcher-lede">{t('home.lede')}</p>
      <HomeNumbers />
      <Waiting />
      <nav aria-label={t('home.modules')}>
        <ul className="launcher-grid">
          {tiles.map((entry) => (
            <li key={entry.label}>
              <Link className="launcher-tile" href={entry.href}>
                <span className="launcher-icon"><ModuleIcon label={entry.label} /></span>
                <span className="launcher-name">{t(entry.label)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
