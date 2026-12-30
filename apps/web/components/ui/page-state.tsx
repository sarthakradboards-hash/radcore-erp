// The one look of a screen that is not the screen asked for (RAD-277): what happened, in plain words, and one way on.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { readFailure } from '../../lib/api/read-failure.ts';
import { t } from '../../lib/i18n/index.ts';
import './form/form.css';

/** `level` 2 is for a part of a page that has its own heading; `titleId` lets the heading take focus. */
export function PageState({ title, titleId, level = 1, action, children }: {
  title: string; titleId?: string; level?: 1 | 2 | undefined; action?: ReactNode; children: ReactNode;
}) {
  const Heading = level === 1 ? 'h1' : 'h2';
  return (
    <div className="page-state">
      <Heading id={titleId} tabIndex={titleId === undefined ? undefined : -1}>{title}</Heading>
      {children}
      {action === undefined ? null : <div className="page-state-action">{action}</div>}
    </div>
  );
}

export const HomeLink = () => <Link className="kit-button kit-button-primary" href="/">{t('notFound.home')}</Link>;

/** The button goes while the read runs again, so the keyboard is first left on the screen (or dialog) around it. */
export function TryAgain({ retry, primary = false }: { retry: () => unknown; primary?: boolean }) {
  return (
    <button type="button" className={primary ? 'kit-button kit-button-primary' : 'kit-button'} onClick={(e) => {
      e.currentTarget.closest<HTMLElement>('[role="dialog"], main')?.focus({ preventScroll: true });
      void retry();
    }}>{t('error.retry')}</button>
  );
}

/** A whole screen whose read failed: a refusal offers the way home, anything else another try. */
export function ReadFailure({ error, retry }: { error: unknown; retry: () => unknown }) {
  const f = readFailure(error);
  return (
    <PageState title={t(f.refused ? 'state.noAccess' : 'state.failed')} action={f.refused ? <HomeLink /> : <TryAgain retry={retry} />}>
      <p role="alert">{f.words}</p>
    </PageState>
  );
}

/** The same, for a part of a screen that has its own heading. */
export function FailedNote({ error, retry }: { error: unknown; retry?: (() => unknown) | undefined }) {
  const f = readFailure(error);
  return <div role="alert" className="kit-form-alert">{f.words}{f.refused || retry === undefined ? null : <> <TryAgain retry={retry} /></>}</div>;
}
