// Search across the app and Home's numbers (RAD-208), put together here because lib-service ranks above the libraries they read.
// Each part asks its own library, which answers within the person's permissions and scope; this file only gathers and caps.
import { jobs, searchWords, serviceTx } from '@radcore/db/service';
import { findParties } from '@radcore/lib-accounts';
import { findLeads } from '@radcore/lib-crm';
import type { In, Out } from '@radcore/lib-common';
import { myOpenTasks } from '@radcore/lib-ops';
import { listScope, type Ctx } from '@radcore/lib-platform';
import { findPurchaseDocuments, purchasingCounts } from '@radcore/lib-purchasing';
import { findSalesDocuments, salesDraftCounts } from '@radcore/lib-sales';
import { findItems, findUnits, shortItemCount } from '@radcore/lib-stock';
import { and, count, desc, inArray } from 'drizzle-orm';
import { SEARCH_PER_KIND, type getHomeNumbers, type search } from '../contract-search.ts';
import { OPEN_JOB_STATUSES } from '../contract-jobs.ts';

/** POST /search/find: the records matching `q` that the person may read, at most SEARCH_PER_KIND of each kind. */
const limit = SEARCH_PER_KIND;
export async function searchAll(ctx: Ctx, { q }: In<typeof search>): Promise<Out<typeof search>> {
  const words = searchWords([jobs.number, jobs.serialNo], q);
  const [partyHits, unitHits, itemHits, docs, buying, leadHits, jobHits] = await Promise.all([
    findParties(ctx, q, limit), findUnits(ctx, q, limit), findItems(ctx, q, limit), findSalesDocuments(ctx, q, limit), findPurchaseDocuments(ctx, q, limit), findLeads(ctx, q, limit),
    words === undefined || !ctx.can('jobs:read') ? [] : serviceTx(ctx).select({ id: jobs.id, title: jobs.number, detail: jobs.status }).from(jobs)
      .where(and(words, listScope(ctx, 'jobs:read', jobs.technicianId))).orderBy(desc(jobs.createdAt), desc(jobs.id)).limit(limit)]);
  const kind = <K extends string>(k: K, rows: { id: string; title: string | null; detail: string | null }[]) =>
    rows.flatMap((r) => (r.title === null ? [] : [{ kind: k, id: r.id, title: r.title, detail: r.detail }]));
  return { hits: [...kind('party', partyHits), ...kind('invoice', docs.invoices), ...kind('quote', docs.quotes), ...kind('order', docs.orders),
    ...kind('delivery', docs.deliveries), ...kind('purchaseOrder', buying.orders), ...kind('bill', buying.bills), ...kind('lead', leadHits),
    ...kind('job', jobHits), ...kind('unit', unitHits), ...kind('item', itemHits)] };
}

/** GET /home-numbers: what waits for this person, only for the areas their role may read, in the order Home shows them. */
export async function homeNumbers(ctx: Ctx): Promise<Out<typeof getHomeNumbers>> {
  const numbers: Out<typeof getHomeNumbers>['numbers'] = [];
  if (ctx.can('jobs:read')) {
    const [row] = await serviceTx(ctx).select({ n: count() }).from(jobs).where(and(inArray(jobs.status, [...OPEN_JOB_STATUSES]), listScope(ctx, 'jobs:read', jobs.technicianId)));
    numbers.push({ key: 'jobsOpen', count: row?.n ?? 0 });
  }
  if (ctx.can('tasks:read')) {
    const { items } = await myOpenTasks(ctx);
    numbers.push({ key: 'tasksOpen', count: items.length }, { key: 'tasksOverdue', count: items.filter((t) => t.overdue).length });
  }
  if (ctx.can('stock:read')) numbers.push({ key: 'belowMinimum', count: await shortItemCount(ctx) });
  if (ctx.can('sales:read')) {
    const d = await salesDraftCounts(ctx);
    numbers.push({ key: 'salesDrafts', count: d.invoices + d.deliveries });
  }
  if (ctx.can('purchasing:read')) {
    const p = await purchasingCounts(ctx);
    numbers.push({ key: 'purchasingWaiting', count: p.ordersPlaced + p.billsDraft });
  }
  return { numbers };
}
