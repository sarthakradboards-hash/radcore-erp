'use client';
// Home's few numbers for this person's role (RAD-208): what GET /home-numbers counts, only for the areas the role may read,
// at most four, each a link to where it is worked. A zero isn't shown, and nothing is when the count can't be read.
import { getHomeNumbers } from '@radcore/lib-service/contract';
import Link from 'next/link';
import { useApiQuery } from '../../lib/api/query.ts';
import { t } from '../../lib/i18n/index.ts';

const WHERE = { jobsOpen: '/workshop/jobs', tasksOpen: '/tasks/my-work', tasksOverdue: '/tasks/my-work', salesDrafts: '/sales/invoices?status=draft',
  purchasingWaiting: '/purchases/orders?status=placed' } as const;

export function HomeNumbers() {
  const q = useApiQuery(getHomeNumbers, {});
  const shown = (q.data?.numbers ?? []).filter((n) => n.count > 0).slice(0, 4);
  if (shown.length === 0) return null;
  return (
    <section aria-labelledby="home-numbers-h">
      <h2 id="home-numbers-h">{t('find.numbers')}</h2>
      <ul className="waiting-list">
        {shown.map((n) => (
          <li key={n.key}>
            <Link className="waiting-row" href={WHERE[n.key]}>
              <span className="waiting-n">{n.count}</span>
              <span>{t(`find.n.${n.key}`)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
