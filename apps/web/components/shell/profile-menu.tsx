'use client';
// The profile menu (RAD-207), opened from the avatar in the top bar: who is signed in and their role, the colour theme
// (Light, Dark or System), the person's own pages, and Sign out. Radix gives the menu its keyboard and ARIA behaviour:
// arrows move, Escape closes, focus returns to the avatar.
import Link from 'next/link';
import { DropdownMenu } from 'radix-ui';
import { useState } from 'react';
import { applyTheme, readTheme, THEMES, type Theme } from '../../lib/theme.ts';
import { t } from '../../lib/i18n/index.ts';
import { signOutAndLeave } from '../auth/sign-out.tsx';
import '../ui/dialog/dialog.css'; // .kit-menu
import '../ui/dialog/style-nonce.ts';
import { useMe } from './session-provider.tsx';

/** Up to two letters of the person's name, for the round badge; the menu's label is what's announced. */
const initials = (name: string): string =>
  name.trim().split(/\s+/).slice(0, 2).map((w) => w.slice(0, 1).toUpperCase()).join('');

export function ProfileMenu() {
  const me = useMe();
  // The server draws Light; the stored choice is read on first use of the menu, never during render.
  const [theme, setTheme] = useState<Theme>('light');
  const [failed, setFailed] = useState(false);
  return (
    <>
    <DropdownMenu.Root modal={false} onOpenChange={(open) => { if (open) setTheme(readTheme()); }}>
      {/* The letters are CSS content from data-initials, not text, so the button's name (its aria-label) needn't repeat them (WCAG 2.5.3). */}
      <DropdownMenu.Trigger className="shell-avatar" data-initials={initials(me.user.displayName)}
        aria-label={t('shell.profile', { name: me.user.displayName })} />
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="kit-menu profile-menu" align="end" sideOffset={6}>
          <DropdownMenu.Label className="profile-who">
            <strong>{me.user.displayName}</strong>
            <span>{me.user.roleName}</span>
          </DropdownMenu.Label>
          <DropdownMenu.Separator className="profile-sep" />
          <DropdownMenu.Label className="profile-label">{t('theme.label')}</DropdownMenu.Label>
          <DropdownMenu.RadioGroup value={theme} onValueChange={(v) => { const next = THEMES.find((x) => x === v) ?? 'light'; applyTheme(next); setTheme(next); }}>
            {THEMES.map((x) => (
              <DropdownMenu.RadioItem key={x} value={x} className="kit-menu-item profile-radio">
                <DropdownMenu.ItemIndicator aria-hidden="true">✓ </DropdownMenu.ItemIndicator>{t(`theme.${x}`)}
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
          <DropdownMenu.Separator className="profile-sep" />
          <DropdownMenu.Item className="kit-menu-item" asChild>
            <Link href="/account/password">{t('password.change')}</Link>
          </DropdownMenu.Item>
          <DropdownMenu.Item className="kit-menu-item" asChild>
            <Link href="/account/sessions">{t('sessions.title')}</Link>
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="profile-sep" />
          <DropdownMenu.Item className="kit-menu-item" onSelect={() => { setFailed(false); signOutAndLeave(me.user.id).catch(() => setFailed(true)); }}>
            {t('auth.signOut')}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    {/* Outside the menu, which has closed by now; the top bar hangs it just below (globals.css). */}
    {failed ? <p role="alert">{t('auth.signOutFailed')}</p> : null}
    </>
  );
}
