'use client';
// Shown when the root layout itself fails. It replaces the whole document, so it brings its own <html>, title and
// stylesheets; Next's built-in page styles itself with a <style> element that the CSP (proxy.ts) blocks.
import { PageState } from '../components/ui/page-state.tsx';
import { t } from '../lib/i18n/index.ts';
import '../styles/tokens.css';
import '../styles/globals.css';
import { referenceOf } from './error.tsx';

export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  const reference = referenceOf(error);
  return (
    <html lang="en-IN">
      <head><title>{`${t('error.title')} · Radboards`}</title></head>
      <body>
        <main className="page-outside">
          <PageState title={t('error.title')} action={<button type="button" className="kit-button kit-button-primary" onClick={retry}>{t('error.retry')}</button>}>
            <p>{t('error.body')}</p>
            {reference ? <p>{t('error.reference', { id: reference })}</p> : null}
          </PageState>
        </main>
      </body>
    </html>
  );
}
