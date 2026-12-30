// The frame of the sign-in, invite and password-reset pages (RAD-277): the company mark over one card. The heading's id
// names the card's form.
import type { ReactNode } from 'react';
import { t } from '../../lib/i18n/index.ts';
import { Wordmark } from '../brand/wordmark.tsx';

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
