// What an edit page says when the document has left draft (RAD-239): where it is, and a link to it, not "someone changed this".
import Link from 'next/link';
import { PageState } from '../../../components/ui/page-state.tsx';
import { t } from '../../../lib/i18n/index.ts';

export function NotEditable({ href, status }: { href: string; status: string }) {
  return (
    <PageState title={t('state.notEditable')} action={<Link className="kit-button kit-button-primary" href={href}>{t('sales.edit.open')}</Link>}>
      <p role="alert">{t('sales.edit.moved', { status })}</p>
    </PageState>
  );
}
