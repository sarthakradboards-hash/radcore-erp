// The reset email's link: /password-reset/new#token=… (ADR-001 §7a). The token never reaches the server in the URL.
import { AuthPage } from '../../../../components/auth/auth-page.tsx';
import { SetPassword } from '../../../../components/auth/set-password.tsx';
import { t } from '../../../../lib/i18n/index.ts';

export const metadata = { title: `${t('reset.newTitle')} · Radboards` };

export default function NewPassword() {
  return (
    <AuthPage title={t('reset.newTitle')}>
      <SetPassword kind="reset" />
    </AuthPage>
  );
}
