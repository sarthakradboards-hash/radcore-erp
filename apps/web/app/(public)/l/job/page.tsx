// A customer's view of their job, opened from the tracking link its workshop shared (W5 RAD-184, ADR-011 §7): /l/job#token=...
// A public page like the invoice's: the token stays in the fragment, is taken once and posted in a body; strict CSP, not indexed.
import { t } from '../../../../lib/i18n/index.ts';
import { JobView } from './job-view.tsx';

export const metadata = {
  title: `${t('service.public.title')} · Radboards`,
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function PublicJobPage() {
  return (
    <main id="main" className="public-invoice">
      <JobView />
    </main>
  );
}
