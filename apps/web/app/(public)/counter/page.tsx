// The customer's counter form (RAD-181): the shop's QR poster links here. Public, unframed, not indexed; its CSP allows
// Turnstile as the enquiry page's does (proxy.ts). Without the site key the page says it isn't available.
import { t } from '../../../lib/i18n/index.ts';
import '../l/invoice/invoice.css';
import { CounterForm } from './counter-form.tsx';

export const metadata = { title: `${t('counter.public.title')} · RadCore`, robots: { index: false, follow: false }, referrer: 'no-referrer' };

export default function CounterPage() {
  const siteKey = process.env['TURNSTILE_SITE_KEY'] ?? '';
  return (
    <main id="main" className="public-invoice">
      <h1 id="counter-title">{t('counter.public.title')}</h1>
      <p>{t('counter.public.intro')}</p>
      {siteKey === '' ? <p role="alert" className="kit-form-alert">{t('counter.public.unavailable')}</p> : <CounterForm siteKey={siteKey} />}
    </main>
  );
}
