// RAD-229 on a real PostgreSQL, as the runtime login: a sent quote emailed to its party. The route checks and queues;
// the job renders the quote's PDF and hands it to a fake mailer. Each test makes its own party, item and quote.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { addParty, openFinancialYear, setCompanyProfile } from '@radcore/lib-accounts';
import { percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { loadConfig, setMailAccount, type Ctx, type Mailer, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addQuote, emailQuoteNow, getQuoteById, QUOTE_EMAIL, quoteEmailJob, sendQuoteNow } from '@radcore/lib-sales';
import { getQuote } from '@radcore/lib-sales/contract';
import { addCategory, addItem } from '@radcore/lib-stock';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import salesRoutes from '../apps/api/src/routes/sales.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156).
const DATE = '2026-11-15';
const KEYS = ['sales:read', 'sales:write', 'parties:write', 'items:write', 'cost:read', 'gst:write', 'company:manage'];
const staff: Principal & { kind: 'user' } = { kind: 'user', userId: randomUUID(), permissions: KEYS, ownScope: [] };
const tag = () => randomBytes(8).toString('hex').toUpperCase();

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the quote email tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('emailing a quote', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, staff, randomUUID(), fn);

  /** A draft quote for a new customer with this email. */
  const draft = async (ctx: Ctx, email: string | null) => {
    const { id: partyId } = await addParty(ctx, { name: `Party ${tag()}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email, addressLine1: '1 Main Road', addressLine2: null, city: 'Pune', pincode: '411001' });
    const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
    const hsn = `8711${String(randomInt(10_000)).padStart(4, '0')}`;
    await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
    const { id: itemId } = await addItem(ctx, { sku: `QE-${tag()}`, name: 'Electric scooter', categoryId, hsn, unit: 'NOS', barcode: null,
      serialised: false, hasChassis: false, purchasePrice: unitPriceString().parse('50000') });
    return (await addQuote(ctx, { partyId, businessDate: DATE, validUntil: null, notes: null, lines: [{ itemId, qty: quantityString().parse('1'),
      rate: unitPriceString().parse('70000'), discountPercent: percentString({ max: '100' }).parse('0') }] })).id;
  };
  const post = async (path: string, as: Principal = staff) => {
    const config = loadConfig(testSettings(), 'api');
    const app = createApp(config, { info: () => undefined, error: () => undefined }, { db, authenticate: async () => as, routes: salesRoutes });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: 'POST', body: '{}',
        headers: { 'content-type': 'application/json', origin: config.publicOrigin, 'idempotency-key': randomUUID() } });
      return [res.status, (await res.json() as { code?: string }).code ?? 'ok'];
    } finally {
      await server.stop();
    }
  };
  /** As sent, without the company's profile that sending needs: one row every test file shares. */
  const markSent = async (id: string) => {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      await c.query(`update radcore.sales_quotes set status = 'sent', number = $2, place_of_supply = '27', taxable = 70000,
        cgst = 1750, sgst = 1750, igst = 0, round_off = 0, total = 73500 where id = $1`, [id, `QT/T/${tag()}`]);
      await c.query('commit');
    } finally {
      c.release();
    }
  };
  const queued = async (quoteId: string) => (await su.query<{ n: string }>(
    "select count(*) n from radcore.jobs_outbox where name = $1 and data->>'quoteId' = $2", [QUOTE_EMAIL.name, quoteId])).rows[0]?.n;

  it('queues a sent quote for a party with an email, and refuses a draft or a party without one', async () => {
    const [id, noEmail] = [await run((ctx) => draft(ctx, 'asha.rao@example.in')), await run((ctx) => draft(ctx, null))];
    expect(await post(`/sales/quotes/${id}/email`)).toEqual([422, 'wrong_status']);
    await markSent(id);
    await markSent(noEmail);
    expect(await post(`/sales/quotes/${noEmail}/email`)).toEqual([422, 'no_email']);
    expect(await post(`/sales/quotes/${id}/email`)).toEqual([200, 'ok']);
    expect([await queued(id), await queued(noEmail)]).toEqual(['1', '0']);
  });

  const runJob = async (quoteId: string) => {
    const send = vi.fn<Mailer['send']>(async () => undefined);
    const alert = vi.fn(async () => undefined);
    await quoteEmailJob({ mailer: { send } }).handle({ input: { quoteId }, by: `user:${staff.userId}` }, randomUUID(), {
      open: (as, _job, work) => runInTransaction(db, WRITE, as, randomUUID(), work), load: async () => staff, alert });
    return { send, alert };
  };
  const row = async (id: string) => (await su.query<{ emailed: boolean; emailed_by: string | null; party_id: string }>(
    'select emailed_at is not null emailed, emailed_by, party_id from radcore.sales_quotes where id = $1', [id])).rows[0];
  const sql = async (text: string, values: unknown[]) => {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      await c.query(text, values);
      await c.query('commit');
    } finally {
      c.release();
    }
  };

  it('records nothing as emailed without a mail account', async () => {
    const id = await run((ctx) => draft(ctx, 'asha.rao@example.in'));
    await markSent(id);
    const send = vi.fn<Mailer['send']>(async () => undefined);
    const alert = vi.fn(async () => undefined);
    await quoteEmailJob({ mailer: { send, live: false } }).handle({ input: { quoteId: id }, by: `user:${staff.userId}` }, randomUUID(), {
      open: (as, _job, work) => runInTransaction(db, WRITE, as, randomUUID(), work), load: async () => staff, alert });
    expect(send).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledOnce();
    expect(await row(id)).toMatchObject({ emailed: false });
  });

  it('refuses at once, queuing nothing, when no mail account is set up', async () => {
    const id = await run((ctx) => draft(ctx, 'asha.rao@example.in'));
    await markSent(id);
    setMailAccount(false);
    try {
      expect(await post(`/sales/quotes/${id}/email`)).toEqual([422, 'no_mail_account']);
    } finally {
      setMailAccount(true);
    }
    expect(await queued(id)).toBe('0');
  });

  it('refuses someone who only reads another’s quote, queuing nothing', async () => {
    const id = await run((ctx) => draft(ctx, 'asha.rao@example.in'));
    await markSent(id);
    const other: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS, ownScope: ['sales:write'] };
    expect(await post(`/sales/quotes/${id}/email`, other)).toEqual([404, 'not_found']);
    expect(await queued(id)).toBe('0');
  });

  it('refuses a second email within minutes, and allows one later', async () => {
    const id = await run((ctx) => draft(ctx, 'asha.rao@example.in'));
    await markSent(id);
    expect(await post(`/sales/quotes/${id}/email`)).toEqual([200, 'ok']);
    expect(await post(`/sales/quotes/${id}/email`)).toEqual([422, 'emailed_recently']);
    await sql("update radcore.sales_quotes set email_queued_at = email_queued_at - interval '6 minutes' where id = $1", [id]);
    expect(await post(`/sales/quotes/${id}/email`)).toEqual([200, 'ok']);
    expect(await queued(id)).toBe('2');
  });

  it('records who emailed it, and logs the look at the address even for a sender who sees it masked', async () => {
    const id = await run((ctx) => draft(ctx, 'asha.rao@example.in'));
    await markSent(id);
    expect((await runJob(id)).send).toHaveBeenCalledOnce();
    expect(await row(id)).toMatchObject({ emailed: true, emailed_by: `user:${staff.userId}` });
    const read = getQuote.output.parse(await run((ctx) => getQuoteById(ctx, { id })));
    expect([typeof read.emailedAt, read.emailedBy?.id]).toEqual(['string', staff.userId]);
    expect((await su.query("select 1 from radcore.access_log where record_table = 'parties' and record_id = $1 and created_by = $2",
      [(await row(id))?.party_id, `user:${staff.userId}`])).rows).toHaveLength(1);
  });

  it('sends nothing for a quote declined, or a party left without an email, while it waited', async () => {
    const [declined, noEmail] = [await run((ctx) => draft(ctx, 'asha.rao@example.in')), await run((ctx) => draft(ctx, null))];
    await markSent(declined);
    await markSent(noEmail);
    await sql("update radcore.sales_quotes set status = 'declined' where id = $1", [declined]);
    expect((await runJob(declined)).send).not.toHaveBeenCalled();
    const gone = await runJob(noEmail);
    expect(gone.send).not.toHaveBeenCalled();
    expect(gone.alert).toHaveBeenCalledOnce();
    expect(await row(declined)).toMatchObject({ emailed: false });
  });

  it('mails the party the quote’s PDF, running as the sender', async () => {
    const send = vi.fn<Mailer['send']>(async () => undefined);
    // Sending needs the company's profile, one row every test file shares, so all of it rolls back.
    const rolledBack = new Error('rolled back');
    await expect(run(async (ctx) => {
      await setCompanyProfile(ctx, { legalName: 'Radboards Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: 'Plot 4, Bhosari MIDC',
        addressLine2: null, city: 'Pune', pincode: '411019', reason: 'A test' });
      await openFinancialYear(ctx, DATE);
      const id = await draft(ctx, 'asha.rao@example.in');
      const { number } = await sendQuoteNow(ctx, { id });
      await emailQuoteNow(ctx, { id });
      await quoteEmailJob({ mailer: { send } }).handle({ input: { quoteId: id }, by: `user:${staff.userId}` }, randomUUID(),
        { open: async (_as, _job, work) => work(ctx), load: async () => staff, alert: async () => undefined });
      const [mail] = send.mock.calls[0] ?? [];
      expect(mail).toMatchObject({ to: 'asha.rao@example.in', subject: `Quotation ${number} from Radboards Pvt Ltd`,
        pdf: { name: `${number.replaceAll('/', '-')}.pdf` } });
      expect(Buffer.from(mail?.pdf?.content.subarray(0, 5) ?? []).toString()).toBe('%PDF-');
      throw rolledBack;
    })).rejects.toBe(rolledBack);
  });
});
