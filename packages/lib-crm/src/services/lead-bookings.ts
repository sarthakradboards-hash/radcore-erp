// A lead's side of a vehicle booking (M3-13, RAD-117, RC-127; the architect's rulings): lib-sales calls these, and no
// route reaches them. Making a booking or quotation converts its lead; losing the last live one sends it back to interested,
// due for a follow-up that day, so it doesn't sit in the pipeline unseen. Each locks the lead's row right after the
// booking's (ADR-006 §1), and leaves a stage activity whose note names the booking.
import { crmTx, leadActivities, leads } from '@radcore/db/crm';
import { AppError, type Ctx, today } from '@radcore/lib-platform';
import { and, eq, inArray } from 'drizzle-orm';

const noLead = () => new AppError('not_found', 'There is no such lead', [{ path: ['leadId'], code: 'unknown', message: 'Choose a lead' }]);

/** A booking or quotation made from a lead the maker may read (else not_found, so no lead id can be tied to one blind).
 * The lead becomes converted and a lost reason is cleared. A booking ends its follow-ups and plan; a quotation, still to
 * be answered, keeps them (D-012), or makes one due today where there is none (ADR-007 §12). */
export async function leadConverted(ctx: Ctx, leadId: string, note: string, quoted = false): Promise<void> {
  const tx = crmTx(ctx);
  const [lead] = await tx.select({ owner: leads.owner, stage: leads.stage, followUpOn: leads.followUpOn }).from(leads).where(eq(leads.id, leadId)).for('update');
  if (lead === undefined || !(ctx.can('leads:read', { owner: lead.owner ?? '' }) || (lead.owner === null && ctx.can('leads:unassigned')))) throw noLead();
  const followUp = !quoted ? { followUpOn: null, planId: null, planStep: null }
    : lead.followUpOn === null ? { followUpOn: today(), followUpToldOn: null } : null;
  if (lead.stage === 'converted') {
    if (followUp !== null) await tx.update(leads).set(followUp).where(eq(leads.id, leadId));
    return;
  }
  await tx.update(leads).set({ stage: 'converted', lostReasonId: null, ...followUp }).where(eq(leads.id, leadId));
  await tx.insert(leadActivities).values({ leadId, kind: 'stage', stage: 'converted', note });
}

/** Each lead's name and last enquiry, for a row that names one (a test ride, RAD-117): a lead the person may not open
 * is left out, as leadOpens judges one. A name isn't a pii field; the phone, which is, isn't answered here. */
export async function leadNames(ctx: Ctx, ids: readonly string[]): Promise<Map<string, { name: string | null; at: string }>> {
  if (ids.length === 0) return new Map();
  const rows = await crmTx(ctx).select({ id: leads.id, name: leads.name, at: leads.lastEnquiryAt, owner: leads.owner }).from(leads)
    .where(inArray(leads.id, [...new Set(ids)]));
  const open = rows.filter((r) => ctx.can('leads:read', { owner: r.owner ?? '' }) || (r.owner === null && ctx.can('leads:unassigned')));
  return new Map(open.map((r) => [r.id, { name: r.name, at: new Date(r.at).toISOString() }]));
}

/** A lead another record names (a test ride, RAD-117): one the person may read, else not_found, so no lead id is tied
 * to a record blind. Answers nothing. */
export async function leadOpens(ctx: Ctx, leadId: string): Promise<void> {
  const [lead] = await crmTx(ctx).select({ owner: leads.owner }).from(leads).where(eq(leads.id, leadId));
  if (lead === undefined || !(ctx.can('leads:read', { owner: lead.owner ?? '' }) || (lead.owner === null && ctx.can('leads:unassigned')))) throw noLead();
}

/** A lead's quotation accepted, or its last one gone while a booking stands: nothing is left to answer, so a lead still converted is chased no more (ADR-007 §12). No
 * read check, unlike leadConverted: whoever may accept the quotation may not open its lead. */
export async function endFollowUps(ctx: Ctx, leadId: string): Promise<void> {
  await crmTx(ctx).update(leads).set({ followUpOn: null, planId: null, planStep: null })
    .where(and(eq(leads.id, leadId), eq(leads.stage, 'converted')));
}

/** A lead's last live booking cancelled, or its live quotation declined or expired: back to interested, its follow-up due
 * `on` (that day). A system move: the cancellation or closing was keyed already (the architect). The caller judges that
 * nothing live is left. With `onlyConverted`, a lead since moved elsewhere by hand is left where it is. */
export async function backToInterested(ctx: Ctx, leadId: string, note: string, on: string, onlyConverted = false): Promise<void> {
  const tx = crmTx(ctx);
  // The update locks the row; a lead is never deleted.
  const [moved] = await tx.update(leads).set({ stage: 'interested', lostReasonId: null, followUpOn: on, followUpToldOn: null })
    .where(and(eq(leads.id, leadId), onlyConverted ? eq(leads.stage, 'converted') : undefined)).returning({ id: leads.id });
  if (moved === undefined) {
    if (onlyConverted) return;
    throw new Error(`lead ${leadId} named by a booking is gone: leads are never deleted`);
  }
  await tx.insert(leadActivities).values({ leadId, kind: 'stage', stage: 'interested', note });
}
