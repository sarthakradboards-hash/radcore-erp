// The invite link: /invite#token=… (ADR-001 §7a). The token never reaches the server in the URL.
import { AuthPage } from '../../../components/auth/auth-page.tsx';
import { SetPassword } from '../../../components/auth/set-password.tsx';
import { t } from '../../../lib/i18n/index.ts';

export const metadata = { title: `${t('invite.title')} · Radboards` };

export default function Invite() {
  return (
    <AuthPage title={t('invite.title')}>
      <SetPassword kind="invite" />
    </AuthPage>
  );
}
