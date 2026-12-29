// RAD-263 on a real PostgreSQL, as the runtime login: a posted invoice's link emailed to its party. The request checks and
// queues; the job makes the link and hands the mail to a fake mailer, inside the test's rolled-back transaction.
import { randomUUID } from 'node:crypto';
import { type Ctx, linkPrincipal, type Mailer, type Principal, setMailAccount } from '@radcore/lib-platform';
import { createDatabase } from '@radcore/lib-platform/runtime';
import {
  cancelInvoiceNow, emailInvoiceNow, getInvoiceById, INVOICE_EMAIL, invoiceByLink, invoiceEmailJob, invoiceLinks,
} from '@radcore/lib-sales';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { rawOf } from '../packages/db/src/tx.ts';
import { actingAs, DATE, invoiceFixture, KEYS, staff } from './invoice-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the invoice email tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('emailing an invoice', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const { failure, inBooks, delivered, posted } = invoiceFixture(db, su);
  /** The invoice a link opens, as its holder. */
  const opened = async (ctx: Ctx, token: string) => {
    const holder = await linkPrincipal(ctx, token, 'sales.invoice_view');
    const view = holder === null ? null : await invoiceByLink(await actingAs(ctx, holder));
    await actingAs(ctx, staff);
    return view;
  };
  /** How many of the invoice's links still work, and how many are stopped: two made in one transaction have no order. */
  const openLinks = async (ctx: Ctx, id: string) => {
    const { items } = await invoiceLinks(ctx, { id });
    const open = items.filter((l) => l.revokedAt === null).length;
    return [open, items.length - open];
  };
  /** The worker's run of the queued email inside the test's transaction. */
  const runEmail = async (ctx: Ctx, invoiceId: string, sender: Principal = staff, send: Mailer['send'] = async () => undefined) => {
    const mail = vi.fn<Mailer['send']>(send);
    const alert = vi.fn(async () => undefined);
    const ran = await failure(invoiceEmailJob({ mailer: { send: mail }, publicOrigin: 'https://radcore.test' }).handle(
      { input: { invoiceId }, by: `user:${staff.userId}` }, randomUUID(), {
        open: async (as, _job, work) => { try { return await work(await actingAs(ctx, as)); } finally { await actingAs(ctx, staff); } },
        load: async () => sender as typeof staff, alert }));
    return { ran, mail, alert };
  };
  /** Test values only, so they go into the statements as they are. */
  const giveEmail = (partyId: string) => su.query(`begin; set local app.principal = 'system:test';
    update radcore.parties set email = 'asha.rao@example.in' where id = '${partyId}'; commit`);
  const stored = async (ctx: Ctx, table: string) =>
    JSON.stringify((await rawOf(ctx.tx).execute(sql.raw(`select to_jsonb(x) j from radcore.${table} x`)) as { rows: unknown[] }).rows);

  it("emails a posted invoice's link to the party's own address, with the link's secret kept nowhere (RAD-263)", async () => {
    const at = await delivered();
    await giveEmail(at.partyId);
    await inBooks(async (ctx) => {
      const inv = await posted(ctx, at);
      expect(await emailInvoiceNow(ctx, { id: inv.id })).toEqual({});
      expect(await failure(emailInvoiceNow(ctx, { id: inv.id }))).toBe('emailed_recently');
      const failed = await runEmail(ctx, inv.id, staff, async (m) => { throw new Error(`refused: ${m.text}`); });
      expect([failed.ran.includes('token='), failed.ran.includes('was not sent')]).toEqual([false, true]);
      // The try that didn't go out leaves no open link, and doesn't read as sent.
      expect([await openLinks(ctx, inv.id), (await getInvoiceById(ctx, { id: inv.id })).emailedAt]).toEqual([[0, 1], null]);
      const { ran, mail } = await runEmail(ctx, inv.id);
      const read = await getInvoiceById(ctx, { id: inv.id });
      expect([ran, read.emailedAt === null, read.emailedBy?.id, JSON.stringify(read).includes('example.in')]).toEqual(['ok', false, staff.userId, false]);
      const [[sent]] = mail.mock.calls as [[Parameters<Mailer['send']>[0]]];
      expect([sent.to, sent.subject, sent.pdf]).toEqual(['asha.rao@example.in', `Invoice ${inv.number} from Radboards Pvt Ltd`, undefined]);
      const token = /https:\/\/radcore\.test\/l\/invoice#token=(\S+)/.exec(sent.text)![1]!;
      expect((await opened(ctx, token))?.number).toBe(inv.number);
      for (const table of ['jobs_outbox', 'audit_log', 'public_links', 'invoice_emails']) {
        const rows = await stored(ctx, table);
        expect([table, rows.includes(inv.id), rows.includes(token)]).toEqual([table, true, false]);
      }
      expect(await stored(ctx, 'jobs_outbox')).toContain(INVOICE_EMAIL.name);
      expect(await openLinks(ctx, inv.id)).toEqual([1, 1]);
      expect((await runEmail(ctx, inv.id)).mail).not.toHaveBeenCalled();
      // Asked again later and failing: it still reads as sent when it last went out, and that email's link stays open.
      await rawOf(ctx.tx).execute(sql`update radcore.invoice_emails set queued_at = queued_at - interval '6 minutes',
        emailed_at = emailed_at - interval '6 minutes' where invoice_id = ${inv.id}`);
      const sentAt = (await getInvoiceById(ctx, { id: inv.id })).emailedAt;
      await emailInvoiceNow(ctx, { id: inv.id });
      await runEmail(ctx, inv.id, staff, async () => { throw new Error('refused'); });
      expect([await openLinks(ctx, inv.id), (await getInvoiceById(ctx, { id: inv.id })).emailedAt]).toEqual([[1, 2], sentAt]);
    });
  });

  it('sends nothing for a sender who has lost invoices:share, or for an invoice cancelled while it waited (RAD-263)', async () => {
    const at = await delivered();
    await giveEmail(at.partyId);
    await inBooks(async (ctx) => {
      const inv = await posted(ctx, at);
      await emailInvoiceNow(ctx, { id: inv.id });
      const lost = await runEmail(ctx, inv.id, { ...staff, permissions: KEYS.filter((k) => k !== 'invoices:share') });
      expect([lost.ran.includes('no longer holds invoices:share'), lost.mail.mock.calls.length]).toEqual([true, 0]);
      await cancelInvoiceNow(ctx, { id: inv.id, businessDate: DATE, reason: 'Wrong buyer' });
      const after = await runEmail(ctx, inv.id);
      expect([after.ran, after.mail.mock.calls.length, (await invoiceLinks(ctx, { id: inv.id })).items.length]).toEqual(['ok', 0, 0]);
      expect(await failure(emailInvoiceNow(ctx, { id: inv.id }))).toBe('wrong_status');
    });
  });

  it('refuses to email without an address or a mail account, queuing nothing (RAD-263)', async () => {
    const at = await delivered();
    await inBooks(async (ctx) => {
      const inv = await posted(ctx, at);
      expect(await failure(emailInvoiceNow(ctx, { id: inv.id }))).toBe('no_email');
      // Through this transaction: it holds the party's row, so another connection would wait for ever.
      await rawOf(ctx.tx).execute(sql`update radcore.parties set email = 'asha.rao@example.in' where id = ${at.partyId}`);
      setMailAccount(false);
      try {
        expect(await failure(emailInvoiceNow(ctx, { id: inv.id }))).toBe('no_mail_account');
      } finally {
        setMailAccount(true);
      }
      expect(await stored(ctx, 'jobs_outbox')).not.toContain(inv.id);
    });
  });
});
