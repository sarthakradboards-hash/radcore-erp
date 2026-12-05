// Meta lead ads (RAD-107). The webhook only says a lead exists (`leadgen_id`); its answers come from a Graph API call,
// which lib-crm's jobs make (RAD-200): a notification is kept waiting, and its job fetches the lead.
import { z } from 'zod';

const NOTIFICATION = z.object({
  object: z.string(),
  entry: z.array(z.object({
    changes: z.array(z.object({ field: z.string(), value: z.object({ leadgen_id: z.union([z.string(), z.number()]).optional(),
      form_id: z.union([z.string(), z.number()]).optional(), page_id: z.union([z.string(), z.number()]).optional() }).loose() })),
  })).max(100),
});

/** A lead a notification names, with its form and page when given. */
export type LeadgenNotice = { leadgenId: string; formId: string | null; pageId: string | null };
const idOrNull = (v: string | number | undefined) => (v === undefined ? null : String(v));

/** Every lead a notification names (one notification can batch several). */
export function leadgenNotices(payload: string): LeadgenNotice[] {
  const n = NOTIFICATION.parse(JSON.parse(payload));
  if (n.object !== 'page') return [];
  return n.entry.flatMap((e) => e.changes).filter((c) => c.field === 'leadgen' && c.value.leadgen_id !== undefined)
    .map((c) => ({ leadgenId: String(c.value.leadgen_id), formId: idOrNull(c.value.form_id), pageId: idOrNull(c.value.page_id) }));
}

/** Meta's Graph API: the origin and version every call goes to (the token only in Authorization, ADR-013 §7). */
export const GRAPH_ORIGIN = 'https://graph.facebook.com';
export const GRAPH_VERSION = 'v21.0';

const LEAD = z.object({
  id: z.string(),
  created_time: z.string().optional(),
  field_data: z.array(z.object({ name: z.string(), values: z.array(z.string()) })).max(100),
});

/** A fetched lead's answers, by Meta's standard field names. */
export type MetaLead = { id: string; phone: string | undefined; name: string | undefined; email: string | undefined;
  createdAt: Date | undefined };

export const parseMetaLead = (body: string): MetaLead => leadOf(LEAD.parse(JSON.parse(body)));

/** A form's leads, one page of a `/{form}/leads` answer, and the cursor of the next page (null on the last). */
export function parseMetaLeads(body: string): { leads: MetaLead[]; after: string | null } {
  const page = z.object({ data: z.array(LEAD).max(100), paging: z.object({ cursors: z.object({ after: z.string() }).optional(), next: z.string().optional() }).optional() })
    .parse(JSON.parse(body));
  return { leads: page.data.map(leadOf), after: page.paging?.next === undefined ? null : (page.paging.cursors?.after ?? null) };
}

/** What Meta says of the page token (`/debug_token`): whether it works, and when it ends (`expires_at` is Unix seconds,
 * 0 or absent for a token that doesn't). */
export type MetaToken = { valid: boolean; expiresAt: Date | null };
export function parseMetaToken(body: string): MetaToken {
  const { data } = z.object({ data: z.object({ is_valid: z.boolean(), expires_at: z.number().optional() }) }).parse(JSON.parse(body));
  return { valid: data.is_valid, expiresAt: data.expires_at === undefined || data.expires_at <= 0 ? null : new Date(data.expires_at * 1000) };
}

function leadOf(lead: z.infer<typeof LEAD>): MetaLead {
  const field = (name: string) => lead.field_data.find((f) => f.name === name)?.values[0]?.trim() || undefined;
  const at = lead.created_time === undefined ? undefined : new Date(lead.created_time);
  return { id: lead.id, phone: field('phone_number'), name: field('full_name'), email: field('email'),
    createdAt: at === undefined || Number.isNaN(at.getTime()) ? undefined : at };
}
