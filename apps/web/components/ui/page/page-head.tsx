'use client';
// The top of a screen (RAD-277): the title and its status badge on the left; on the right at most two plain buttons, then
// the one filled main button, with rare or risky actions under "More". One short line of intro below.
import type { ReactNode, Ref } from 'react';
import { t } from '../../../lib/i18n/index.ts';
import { Menu, type MenuItem } from '../dialog/menu.tsx';

export function PageHead({ title, badge, actions, more, intro, heading, id }: {
  title: string; id?: string; badge?: ReactNode | undefined; actions?: ReactNode; more?: readonly MenuItem[] | undefined; intro?: string;
  /** For a page that moves focus to its heading. */
  heading?: Ref<HTMLHeadingElement> | undefined;
}) {
  return (
    <>
      <div className="page-head">
        <div className="page-head-title"><h1 id={id} ref={heading} tabIndex={heading === undefined ? undefined : -1}>{title}</h1>{badge}</div>
        <div className="page-head-actions">{more === undefined || more.length === 0 ? null : <Menu label={t('menu.more')} items={more} />}{actions}</div>
      </div>
      {intro === undefined ? null : <p className="page-intro">{intro}</p>}
    </>
  );
}
