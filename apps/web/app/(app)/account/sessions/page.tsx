// Where you're signed in (M1-45), under the shared page head (RAD-277). The shell's one <main> already wraps it.
import { SessionsList } from '../../../../components/auth/sessions-list.tsx';
import { PageHead } from '../../../../components/ui/page/page-head.tsx';
import { t } from '../../../../lib/i18n/index.ts';

export const metadata = { title: `${t('sessions.title')} · Radboards` };

export default function SessionsPage() {
  return (
    <>
      <PageHead title={t('sessions.title')} />
      <div className="kit-card"><SessionsList /></div>
    </>
  );
}
