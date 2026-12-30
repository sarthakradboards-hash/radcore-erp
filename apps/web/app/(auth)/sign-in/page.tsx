import { AuthPage } from '../../../components/auth/auth-page.tsx';
import { SignInPage } from '../../../components/auth/sign-in.tsx';
import { t } from '../../../lib/i18n/index.ts';

export const metadata = { title: `${t('signIn.title')} · Radboards` };

export default function SignIn() {
  return (
    <AuthPage title={t('signIn.title')}>
      <SignInPage />
    </AuthPage>
  );
}
