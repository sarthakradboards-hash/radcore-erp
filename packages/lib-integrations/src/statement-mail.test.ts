// RAD-205 (a): the sender proof and the parse, on mails made here and signed with a key made here. No bank mail,
// no committed key. The resolver answers from a table, so no test asks the network.
import { generateKeyPairSync } from 'node:crypto';
import { dkimSign } from 'mailauth/lib/dkim/sign';
import { describe, expect, it } from 'vitest';
import { MAIL_MAX_ATTACHMENTS, statementMail, type MailResolver } from './statement-mail.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const keyText = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const dns = (records: Record<string, string>): MailResolver => async (name) => {
  const r = records[name];
  if (r === undefined) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
  return [[r]];
};
const BANK = { 's._domainkey.bank.example': `v=DKIM1; k=rsa; p=${keyText}`, '_dmarc.bank.example': 'v=DMARC1; p=reject' };
const EVIL = { 's._domainkey.evil.example': `v=DKIM1; k=rsa; p=${keyText}`, '_dmarc.evil.example': 'v=DMARC1; p=reject' };

const mail = (from: string, files = 1, body = 'Your statement is attached.') => {
  const parts = Array.from({ length: files }, (_, i) =>
    `--b\r\nContent-Type: text/csv; name="s${i}.csv"\r\nContent-Disposition: attachment; filename="s${i}.csv"\r\nContent-Transfer-Encoding: 7bit\r\n\r\ndate,amount\r\n2026-12-01,100.00\r\n`).join('');
  return `From: Bank <${from}>\r\nTo: books@company.example\r\nSubject: Statement\r\nMessage-ID: <m1@${from.split('@')[1]}>\r\nDate: Sat, 5 Dec 2026 10:00:00 +0000\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\n${body}\r\n${parts}--b--\r\n`;
};
const signed = async (domain: string, text: string, extra = {}) => {
  const { signatures, errors } = await dkimSign(text, { signatureData: [{ signingDomain: domain, selector: 's', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), ...extra }] });
  expect(errors).toEqual([]);
  return Buffer.from(signatures + text);
};

describe('the statements mailbox', () => {
  it('takes a mail signed and aligned for the bank, with its attachments', async () => {
    const r = await statementMail(await signed('bank.example', mail('alerts@bank.example')), 'bank.example', dns(BANK));
    expect(r).toMatchObject({ ok: true, from: 'bank.example', messageId: '<m1@bank.example>', subject: 'Statement' });
    expect(r.ok ? r.attachments.map((a) => [a.filename, a.content.toString().includes('2026-12-01')]) : null).toEqual([['s0.csv', true]]);
  });

  it('takes a subdomain of the rule, not a look-alike', async () => {
    const dkim = { 's._domainkey.mail.bank.example': BANK['s._domainkey.bank.example'], '_dmarc.mail.bank.example': 'v=DMARC1; p=reject' };
    expect((await statementMail(await signed('mail.bank.example', mail('a@mail.bank.example')), 'bank.example', dns({ ...BANK, ...dkim }))).ok).toBe(true);
    // The attacker's own domain passes DKIM and DMARC for itself, and still isn't the bank.
    expect(await statementMail(await signed('evil.example', mail('a@evil.example')), 'bank.example', dns(EVIL))).toEqual({ ok: false, reason: 'wrong_sender' });
    const alike = { 's._domainkey.bank.example.evil.example': BANK['s._domainkey.bank.example'], '_dmarc.bank.example.evil.example': 'v=DMARC1; p=reject' };
    expect(await statementMail(await signed('bank.example.evil.example', mail('a@bank.example.evil.example')), 'bank.example', dns(alike))).toEqual({ ok: false, reason: 'wrong_sender' });
    const notBank = { 's._domainkey.notbank.example': BANK['s._domainkey.bank.example'], '_dmarc.notbank.example': 'v=DMARC1; p=reject' };
    expect(await statementMail(await signed('notbank.example', mail('a@notbank.example')), 'bank.example', dns(notBank))).toEqual({ ok: false, reason: 'wrong_sender' });
  });

  it('refuses a forged or altered mail, and one signed for another domain than its From', async () => {
    expect(await statementMail(Buffer.from(mail('a@bank.example')), 'bank.example', dns(BANK))).toEqual({ ok: false, reason: 'not_authenticated' });
    const real = (await signed('bank.example', mail('a@bank.example'))).toString();
    expect(await statementMail(Buffer.from(real.replace('Your statement', 'Pay me')), 'bank.example', dns(BANK))).toEqual({ ok: false, reason: 'not_authenticated' });
    expect(await statementMail(await signed('evil.example', mail('a@bank.example')), 'bank.example', dns({ ...BANK, ...EVIL }))).toEqual({ ok: false, reason: 'not_authenticated' });
    expect(await statementMail(await signed('bank.example', mail('a@bank.example')), 'bank.example', dns({}))).toEqual({ ok: false, reason: 'not_authenticated' });
  });

  it('refuses a signature that covers only the start of the body', async () => {
    const r = await statementMail(await signed('bank.example', mail('a@bank.example'), { maxBodyLength: 20 }), 'bank.example', dns(BANK));
    expect(r).toEqual({ ok: false, reason: 'not_authenticated' });
  });

  it('limits what it reads', async () => {
    expect(await statementMail(await signed('bank.example', mail('a@bank.example', MAIL_MAX_ATTACHMENTS + 1)), 'bank.example', dns(BANK))).toEqual({ ok: false, reason: 'too_many_attachments' });
    expect(await statementMail(await signed('bank.example', mail('a@bank.example', 0)), 'bank.example', dns(BANK))).toEqual({ ok: false, reason: 'no_attachment' });
    expect(await statementMail(Buffer.alloc(30 * 1024 * 1024 + 1), 'bank.example', dns(BANK))).toEqual({ ok: false, reason: 'too_big' });
    // A rule with no real domain matches nothing.
    expect(await statementMail(await signed('bank.example', mail('a@bank.example')), 'com', dns(BANK))).toEqual({ ok: false, reason: 'wrong_sender' });
  });
});
