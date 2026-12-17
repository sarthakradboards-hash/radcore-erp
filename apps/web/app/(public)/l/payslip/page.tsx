// A payslip, opened from the link its employee made (RAD-218, ADR-014 §9, ADR-001 §6a, §7a): /l/payslip#token=...
// A public page like the invoice's: no sign-in, no menu, the token taken once from the fragment, never indexed.
import { t } from '../../../../lib/i18n/index.ts';
import { PayslipView } from './payslip-view.tsx';

export const metadata = {
  title: `${t('hr.slip.public.title')} · Radboards`,
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function PublicPayslipPage() {
  return (
    <main id="main" className="public-invoice">
      <PayslipView />
    </main>
  );
}
