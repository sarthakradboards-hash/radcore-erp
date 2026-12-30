// Our own page, because Next's built-in one styles itself with a <style> element that the CSP (proxy.ts) blocks.
import { HomeLink, PageState } from '../components/ui/page-state.tsx';
import { t } from '../lib/i18n/index.ts';

export const metadata = { title: `${t('notFound.title')} · Radboards` };

export default function NotFound() {
  return (
    <main className="page-outside">
      <PageState title={t('notFound.title')} action={<HomeLink />}><p>{t('notFound.body')}</p></PageState>
    </main>
  );
}
