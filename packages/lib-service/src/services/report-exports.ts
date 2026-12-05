// The job register's export (RAD-189, ADR-011 §11): the register's own rows, a page at a time, so a file shows what the
// screen shows under the same filter. It is read as the person who started it, in the export job's one snapshot. The
// stage and warranty are written as their codes, as accounts' exports write theirs; times in India wall time, as the screen shows.
import { momentToIndiaTime } from '@radcore/lib-common';
import { exportOf, type Ctx, type ModuleExport } from '@radcore/lib-platform';
import { jobRegisterExport } from '../contract-jobs.ts';
import { jobRegister } from './register.ts';

type Filter = Parameters<typeof jobRegister>[1]['filter'];

const registerRows = async (ctx: Ctx, filter: Filter, page: { after?: string; limit: number }) => {
  const r = await jobRegister(ctx, { filter, ...page });
  return { items: r.items.map((j) => ({ 'Service No': j.number, Stage: j.status, Customer: j.customer, Model: j.model, 'Serial number': j.serialNo,
    Issue: j.issue, Warranty: j.warranty, Technician: j.technician?.displayName ?? null, Received: momentToIndiaTime(j.receivedAt), Closed: j.closedAt === null ? null : momentToIndiaTime(j.closedAt),
    'Days open': j.daysOpen })), next: r.next };
};

/** lib-service's exports, for the API's `...defineExport(serviceExports)` and the worker's export job. */
export const serviceExports: readonly ModuleExport[] = [exportOf(jobRegisterExport, registerRows)];
