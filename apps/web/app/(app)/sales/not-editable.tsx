// What an edit page says when the document has left draft (RAD-239): where it is, and a link to it, not "someone changed this".
import Link from 'next/link';
import { t } from '../../../lib/i18n/index.ts';

export function NotEditable({ href, status }: { href: string; status: string }) {
  return <p role="alert" className="kit-form-alert">{t('sales.edit.moved', { status })} <Link href={href}>{t('sales.edit.open')}</Link></p>;
}
