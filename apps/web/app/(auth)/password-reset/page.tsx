import { AuthPage } from '../../../components/auth/auth-page.tsx';
import { RequestReset } from '../../../components/auth/set-password.tsx';
import { t } from '../../../lib/i18n/index.ts';

export const metadata = { title: `${t('reset.title')} · Radboards` };

export default function PasswordReset() {
  return (
    <AuthPage title={t('reset.title')}>
      <p className="page-intro">{t('reset.intro')}</p>
      <RequestReset />
    </AuthPage>
  );
}
