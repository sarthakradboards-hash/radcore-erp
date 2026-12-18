// Leads as a list or a board (RAD-220): the two views of one set of records, side by side in the control panel.
import Link from 'next/link';
import '../../../components/ui/form/form.css'; // .kit-button
import { t } from '../../../lib/i18n/index.ts';

export function ViewSwitch({ on }: { on: 'list' | 'board' }) {
  return (
    <nav aria-label={t('crm.view.label')} className="crm-views">
      <Link className="kit-button" href="/crm/leads" aria-current={on === 'list' ? 'page' : undefined}>{t('crm.view.list')}</Link>
      <Link className="kit-button" href="/crm/board" aria-current={on === 'board' ? 'page' : undefined}>{t('crm.view.board')}</Link>
    </nav>
  );
}
