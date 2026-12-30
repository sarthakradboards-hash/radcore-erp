// The one look of a screen that is not the screen asked for (RAD-277): what happened, in plain words, and one way on.
import Link from 'next/link';
import type { ReactNode } from 'react';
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
