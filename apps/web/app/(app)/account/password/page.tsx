// Changing your password (M1-45), under the shared page head (RAD-277). The shell's one <main> already wraps it.
import { ChangePassword } from '../../../../components/auth/change-password.tsx';
import { PageHead } from '../../../../components/ui/page/page-head.tsx';
import { t } from '../../../../lib/i18n/index.ts';

export const metadata = { title: `${t('password.title')} · Radboards` };

export default function Password() {
  return (
    <>
      <PageHead title={t('password.title')} />
      <ChangePassword />
    </>
  );
}
