// The frame of the sign-in, invite and password-reset pages (RAD-277): the company mark over one card. The heading's id
// names the card's form.
import { useEffect, type ReactNode } from 'react';
import { t } from '../../lib/i18n/index.ts';
import { Wordmark } from '../brand/wordmark.tsx';

/** Inside a form of these pages: the cursor starts in its first box. A timer, since the boxes are disabled until the page
 * takes over; in the signed-out dialog there is no .auth-page, and the dialog places the cursor itself. */
export function FocusFirst() {
  useEffect(() => {
    const id = setTimeout(() => document.querySelector<HTMLInputElement>('.auth-page input')?.focus());
    return () => clearTimeout(id);
  }, []);
  return null;
}

export function AuthPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="auth-page">
      <Wordmark className="shell-wordmark" label={t('shell.brand')} />
      <div className="kit-card">
        <h1 id="auth-title">{title}</h1>
        {children}
      </div>
    </main>
  );
}
