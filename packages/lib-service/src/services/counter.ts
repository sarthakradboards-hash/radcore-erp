// The counter form (ADR-011 §2, §7; W2, RAD-181): the customer's own form from the shop's QR poster, stored as an
// `at_counter` job with no number, clock, technician or party; staff list it, receive it (jobs.ts) or discard it, and
// a sweep deletes one nobody received in time. The door is built at start with the captcha check, as the enquiry form is.
import { jobs, productTypes, serviceModels, serviceTx } from '@radcore/db/service';
import type { In, Out } from '@radcore/lib-common';
import { AppError, defineRoute, type Ctx, type JobContract } from '@radcore/lib-platform';
import { and, asc, eq, lt } from 'drizzle-orm';
import { z } from 'zod';
import { discardCounterForm, listCounterFormModels, listCounterForms, submitCounterForm } from '../contract-counter.ts';
import { COUNTER_FORM_HOURS } from '../settings.ts';
import { jobModels } from './jobs.ts';

/** Whether the captcha service passes a token (Turnstile, checked outside the transaction). */
export type Captcha = (token: string) => Promise<boolean>;

/** The door's routes, made at start with the captcha check. */
export const createCounterForm = (captcha: Captcha) => ({ routes: [
  defineRoute(listCounterFormModels, publicModels),
  defineRoute(submitCounterForm, takeCounterForm, { before: (input: In<typeof submitCounterForm>) => captcha(input.captcha) }),
] });

/** GET /public/counter-form/models: names only, no SKU. */
async function publicModels(ctx: Ctx): Promise<Out<typeof listCounterFormModels>> {
  const { items, types } = await jobModels(ctx);
  return { items: items.map((i) => ({ itemId: i.itemId, name: i.name, productTypeId: i.productTypeId })), types };
}

/** POST /public/counter-forms: refused here, inside the transaction, so a retry of a stored form replays its answer. */
export async function takeCounterForm(ctx: Ctx, f: In<typeof submitCounterForm>,
  { before: passed }: { before: boolean }): Promise<Record<string, never>> {
  if (!passed) throw new AppError('captcha_failed', 'Please confirm you’re not a robot, then send it again');
  const tx = serviceTx(ctx);
  const [model] = f.itemId === null ? [] : await tx.select({ type: serviceModels.productTypeId }).from(serviceModels).where(eq(serviceModels.itemId, f.itemId));
  if (f.itemId !== null && model === undefined) {
    throw new AppError('not_a_model', 'That isn’t a model we service', [{ path: ['itemId'], code: 'not_a_model', message: 'Choose a model from the list' }]);
  }
  const productTypeId = model?.type ?? f.productTypeId;
  if (productTypeId !== null && (await tx.select({ id: productTypes.id }).from(productTypes)
    .where(and(eq(productTypes.id, productTypeId), eq(productTypes.active, true)))).length === 0) {
    throw new AppError('invalid_input', 'Choose the product type', [{ path: ['productTypeId'], code: 'invalid', message: 'Choose the product type' }]);
  }
  // The warranty is worked out at "Receive device", from the sale date; until then a placeholder.
  await tx.insert(jobs).values({ status: 'at_counter', itemId: f.itemId, modelText: f.itemId === null ? f.modelText : null, productTypeId,
    serialNo: f.serialNo, colour: f.colour, issue: f.issue, warranty: 'non_warranty', counterName: f.name, counterPhone: f.phone,
    counterEmail: f.email, counterCity: f.city, counterPincode: f.pincode });
  return {};
}

/** GET /jobs/counter. */
export async function counterForms(ctx: Ctx): Promise<Out<typeof listCounterForms>> {
  // A form has no owner: it is seen by whoever holds jobs:intake at all scope.
  if (!ctx.can('jobs:intake')) return { forms: [] };
  const rows = await serviceTx(ctx).select().from(jobs).where(eq(jobs.status, 'at_counter')).orderBy(asc(jobs.createdAt), asc(jobs.id)).limit(500);
  return { forms: rows.map((r) => ({ id: r.id, at: r.createdAt.toISOString(), name: r.counterName ?? '', phone: r.counterPhone ?? '', email: r.counterEmail,
    city: r.counterCity, pincode: r.counterPincode, itemId: r.itemId, modelText: r.modelText, productTypeId: r.productTypeId, serialNo: r.serialNo,
    colour: r.colour, issue: r.issue })) };
}

/** POST /jobs/:id/discard: the form is deleted (it holds personal data, and no number was drawn for it). */
export async function discardForm(ctx: Ctx, { id }: In<typeof discardCounterForm>): Promise<Out<typeof discardCounterForm>> {
  const gone = await serviceTx(ctx).delete(jobs).where(and(eq(jobs.id, id), eq(jobs.status, 'at_counter'))).returning({ id: jobs.id });
  if (gone.length === 0) throw new AppError('not_found', 'There is no such form');
  return {};
}

/** Every hour: a form not received within `service.counter_form_hours` is deleted, as a discarded one is. */
export const counterFormsSweep: JobContract<object | null> = {
  name: 'service.counter-forms-sweep',
  principal: { kind: 'system', name: 'counter-forms-sweep', permissions: [] },
  input: z.strictObject({}).nullable(),
  every: '17 * * * *',
  oneAtATime: true,
};

export async function sweepCounterForms(ctx: Ctx): Promise<void> {
  const cutoff = new Date(Date.now() - ctx.settings.get(COUNTER_FORM_HOURS) * 3_600_000);
  await serviceTx(ctx).delete(jobs).where(and(eq(jobs.status, 'at_counter'), lt(jobs.createdAt, cutoff)));
}
