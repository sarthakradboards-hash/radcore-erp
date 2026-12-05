// The statements mailbox (RAD-205 part a; ADR-003 §2, §7; RC-144): a mail is believed only when DKIM and DMARC pass
// for the author domain, with the DKIM signature aligned to it, and that domain is the rule's own exact domain (or a
// subdomain of it). A substring match, or a header the mail brought with it, proves nothing. The mail's bytes are
// all that is read; DNS is asked through the resolver given, which has a timeout (`mailResolver`).
import { Resolver } from 'node:dns/promises';
import { authenticate } from 'mailauth';
import { simpleParser } from 'mailparser';

/** ADR-003 §7: a message is at most 30 MB, with at most 10 attachments. */
export const MAIL_MAX_BYTES = 30 * 1024 * 1024;
export const MAIL_MAX_ATTACHMENTS = 10;

export type MailResolver = (name: string, rr: string) => Promise<string[] | string[][]>;
export type StatementAttachment = { filename: string; contentType: string; content: Buffer };
export type StatementMail =
  | { ok: true; from: string; messageId: string | null; subject: string; attachments: StatementAttachment[] }
  | { ok: false; reason: 'too_big' | 'unreadable' | 'not_authenticated' | 'wrong_sender' | 'too_many_attachments' | 'no_attachment' };

/** DNS for mailauth: a few seconds and two tries a lookup, so a dead name server can't hold the job (ADR-003 §7). */
export function mailResolver(): MailResolver {
  const r = new Resolver({ timeout: 3000, tries: 2 });
  return (name, rr) => r.resolve(name, rr) as Promise<string[] | string[][]>;
}

const within = (domain: string, root: string) => domain === root || domain.endsWith(`.${root}`);

/** Reads one raw mail for a rule that names the bank's exact `senderDomain`. */
export async function statementMail(raw: Buffer, senderDomain: string, resolver: MailResolver): Promise<StatementMail> {
  if (raw.length > MAIL_MAX_BYTES) return { ok: false, reason: 'too_big' };
  const root = senderDomain.trim().toLowerCase().replace(/\.$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(root)) return { ok: false, reason: 'wrong_sender' };
  let proof;
  try {
    // No `ip`, so SPF isn't judged: a forwarded copy keeps the bank's DKIM, not its network. `l=` signatures are refused below.
    proof = await authenticate(raw, { resolver, disableArc: true, disableBimi: true });
  } catch { return { ok: false, reason: 'unreadable' }; }
  const dmarc = proof.dmarc;
  if (dmarc === false || dmarc.status.result !== 'pass' || dmarc.alignment?.dkim?.result === undefined) return { ok: false, reason: 'not_authenticated' };
  // A signature that covers only part of the body would let a forger append to a real mail.
  if ((dmarc.alignment.dkim.underSized ?? 0) > 0) return { ok: false, reason: 'not_authenticated' };
  const from = (dmarc.status.header?.from ?? '').toLowerCase();
  if (!within(from, root)) return { ok: false, reason: 'wrong_sender' };
  let mail;
  try { mail = await simpleParser(raw, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true }); } catch { return { ok: false, reason: 'unreadable' }; }
  const files = mail.attachments.filter((a) => a.contentDisposition === 'attachment' && a.content.length > 0);
  if (files.length > MAIL_MAX_ATTACHMENTS) return { ok: false, reason: 'too_many_attachments' };
  if (files.length === 0) return { ok: false, reason: 'no_attachment' };
  return {
    ok: true, from, messageId: mail.messageId ?? null, subject: mail.subject ?? '',
    attachments: files.map((a, i) => ({ filename: a.filename ?? `attachment-${i + 1}`, contentType: a.contentType, content: a.content })),
  };
}
