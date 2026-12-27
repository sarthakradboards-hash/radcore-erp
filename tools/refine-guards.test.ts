// A refine that does arithmetic judges only fields that parsed (ui on RAD-168; RAD-152, RAD-153): zod runs an object's
// refine even after one of its fields failed, and dec() throws on anything that isn't a plain decimal, so a bad amount
// or rate answered 500 instead of 400. Over the real routes: the expense lines' tax heads (POST and PUT /expenses), a
// GST rate's supply kind (PUT /gst/rates) a GST payment's heads (POST /gst/payments, e2e-playwright on #493) and an advance's amount and monthly amount (POST /payroll/advances). PUT
// /tds/rates is tools/tds-rates.test.ts's.
import { randomUUID } from 'node:crypto';
import { loadConfig, type Principal } from '@radcore/lib-platform';
import { createDatabase } from '@radcore/lib-platform/runtime';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import accountRoutes from '../apps/api/src/routes/accounts.ts';
import gstRoutes from '../apps/api/src/routes/gst.ts';
import payrollRoutes from '../apps/api/src/routes/payroll.ts';

const url = process.env['TEST_DATABASE_URL'];
const BY: Principal = { kind: 'system', name: 'test', permissions: ['expenses:write', 'gst:write', 'payments:write', 'payroll:pay'] };
const line = (o: Record<string, unknown>) => ({ categoryId: randomUUID(), accountId: randomUUID(), description: null, taxable: '100.00', gstRate: '18',
  cgst: '9.00', sgst: '9.00', igst: '0.00', ...o });
const expense = (o: Record<string, unknown>) => ({ businessDate: '2026-11-10', supplierId: null, supplierInvoiceNumber: 'B-1',
  supplierInvoiceDate: '2026-11-10', supplierGstin: null, payFromAccountId: null, statedTotal: '118.00', fileId: null, notes: null,
  lines: [line(o)] });

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the refine-guard tests must run, not skip');
});

describe.skipIf(!url)('refines over bad figures', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
  });

  it('answers 400, never 500, for a tax head or a rate that isn’t a number', async () => {
    const cfg = loadConfig(testSettings(), 'api');
    const server = await listen(createApp(cfg, { info: vi.fn(), error: vi.fn() },
      { db, authenticate: async () => BY, routes: [...accountRoutes, ...gstRoutes, ...payrollRoutes] }), 0, '127.0.0.1');
    try {
      const send = (method: string, path: string, body: Record<string, unknown>) => fetch(`http://127.0.0.1:${server.port}${path}`, {
        method, body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', origin: cfg.publicOrigin, 'sec-fetch-site': 'same-origin', 'idempotency-key': randomUUID() },
      }).then((r) => r.status);
      const heads = [{ cgst: 'abc' }, { sgst: '' }, { igst: 'nine' }];
      expect(await Promise.all(heads.map((h) => send('POST', '/expenses', expense(h))))).toEqual([400, 400, 400]);
      expect(await Promise.all(heads.map((h) => send('PUT', `/expenses/${randomUUID()}`, expense(h))))).toEqual([400, 400, 400]);
      const rate = (r: string) => send('PUT', '/gst/rates', { hsn: '8711', effectiveFrom: '2026-11-01', rate: r, source: 'Test', note: null,
        supplyKind: 'taxable', reason: 'Test' });
      expect(await Promise.all([rate('abc'), rate('')])).toEqual([400, 400]);
      const paid = (h: Record<string, unknown>) => send('POST', '/gst/payments', { businessDate: '2026-11-10', cpin: '12345678901234',
        cin: '12345678901234SBIN', accountId: randomUUID(), igst: '0', cgst: '100', sgst: '0', cess: '0', ...h });
      expect(await Promise.all([paid({ cgst: 'ten' }), paid({ igst: '' }), paid({ cess: 'nine' })])).toEqual([400, 400, 400]);
      const advance = (h: Record<string, unknown>) => send('POST', '/payroll/advances', { employeeId: randomUUID(), amount: '1000', perMonth: '100', accountId: randomUUID(), ...h });
      expect(await Promise.all([advance({ perMonth: 'abc' }), advance({ amount: '' }), advance({ amount: 'x', perMonth: 'y' })])).toEqual([400, 400, 400]);
    } finally {
      await server.stop();
    }
  });
});
