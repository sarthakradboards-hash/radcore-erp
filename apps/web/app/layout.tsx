import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import { SignedOutDialog } from '../components/auth/signed-out-dialog.tsx';
import { LiveRegion } from '../components/ui/live-region.tsx';
import { SavedLink } from '../components/ui/saved-link.tsx';
import { ApiProvider } from '../lib/api/provider.tsx';
import { ClientErrorListener } from '../lib/errors/client-error-listener.tsx';
import { t } from '../lib/i18n/index.ts';
import { THEME_SCRIPT } from '../lib/theme.ts';
import { OfflineBanner } from '../lib/offline/offline-banner.tsx';
import '../styles/tokens.css';
import '../styles/globals.css';

export const metadata = { title: 'Radboards' };
// viewport-fit=cover lets the home-screen app use the whole screen; globals.css pads the notch back in (RC-219).
export const viewport = { colorScheme: 'light dark', width: 'device-width', initialScale: 1, viewportFit: 'cover' };
// Every screen renders per request, so each gets its own CSP nonce (proxy.ts) and is never cached (no-store).
export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The proxy's per-request nonce, from the CSP it set, so the one inline script below is allowed (RAD-207).
  const nonce = /'nonce-([^']+)'/.exec((await headers()).get('content-security-policy') ?? '')?.[1];
  return (
    // suppressHydrationWarning: the script sets data-theme before React sees <html>.
    <html lang="en-IN" suppressHydrationWarning>
      <head><script nonce={nonce} suppressHydrationWarning>{THEME_SCRIPT}</script></head>
      <body>
        <ClientErrorListener />
        <OfflineBanner />
        {/* Ahead of the page: its line sits in the flow, above it. */}
        <SavedLink />
        <ApiProvider>
          {children}
          <SignedOutDialog />
        </ApiProvider>
        <LiveRegion />
        {/* Shown by CSS alone, and only below the supported-browser floor (decisions.md, 7 Nov). */}
        <div className="browser-floor">
          {/* Not an h1: Next reads the first one out on a page change, hidden or not (RAD-269). */}
          <p role="heading" aria-level={1}>{t('browser.title')}</p>
          <p>{t('browser.body')}</p>
        </div>
      </body>
    </html>
  );
}
