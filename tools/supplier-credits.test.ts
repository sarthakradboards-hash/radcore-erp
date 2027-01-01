// RAD-191 (W12; ADR-011 §10; ADR-006's supplier_credit entry) on a real PostgreSQL, as the runtime login: a supplier's credit
// note booked from its own number, date and file. Dr Creditors, Cr Cost of Goods Sold, Cr Input GST at the note's rates; its tax
// lines reverse in gst_inward_lines (sign -1); its number is unique per supplier; it's a payable credit.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, applyCredit, journalEntryById, journalPage, openFinancialYear, postEntry, reverseCreditApplication, toPayParty } from '@radcore/lib-accounts';
import { gstinCheckChar, moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { postSupplierCredit, purchaseRegister } from '@radcore/lib-purchasing';
import { addCategory, addItem } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DATE = '2026-11-15';
const KEYS = ['purchasing:read', 'warranty_claims:write', 'parties:write', 'parties:manage', 'items:write', 'gst:write', 'journal:read', 'stock:read', 'cost:read', 'reports:read'];
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const letters = (n: number) => [...randomBytes(n)].map((b) => String.fromCharCode(65 + (b % 26))).join('');
const gstin = (state: string) => {
  const first14 = `${state}${letters(3)}C${letters(1)}${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}${letters(1)}1Z`;
  return `${first14}${gstinCheckChar(first14)}`;
};

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the supplier credit tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('supplier credits', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const asSu = async (fn: (c: pg.PoolClient) => Promise<void>) => {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      await fn(c);
      await c.query('commit');
    } finally {
      c.release();
    }
  };
  const person = async (): Promise<Principal> => {
    const key = `t_${letters(10).toLowerCase()}`;
    let userId = '';
    await asSu(async (c) => {
      await c.query("insert into radcore.roles (key, name, description, second_factor_required) values ($1, $1, 'Test', false)", [key]);
      userId = (await c.query<{ id: string }>(`insert into radcore.users (email, display_name, role) values ($1, 'Test person', $2) returning id`,
        [`credits-${randomUUID()}@example.test`, key])).rows[0]?.id ?? '';
    });
    return { kind: 'user', userId, permissions: KEYS, role: key };
  };
  const file = async (kind = 'supplier_credit') => {
    const id = randomUUID();
    await asSu(async (c) => {
      await c.query(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status)
        values ($1, $2, $3, 'note.pdf', 'application/pdf', 2048, 'ready')`, [id, kind, `${kind}/${id}`]);
    });
    return id;
  };
  async function setup(o: { registered?: boolean; state?: string } = {}) {
    const staff = await person();
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: supplierId } = await addParty(ctx, { name: `Supplier ${tag()}`, kinds: ['supplier'], gstin: o.registered === false ? null : gstin(o.state ?? '27'), pan: null,
        composition: false, stateCode: o.state ?? '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8714${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2026-04-01', rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `C-${tag()}`, name: 'Motor', categoryId, hsn, unit: 'NOS', barcode: null, serialised: false,
        hasChassis: false, purchasePrice: unitPriceString().parse('1000') });
      return { supplierId, itemId };
    }, staff);
    return { ...made, staff };
  }
  type At = Awaited<ReturnType<typeof setup>>;
  const book = async (at: At, noteNumber: string, o: { qty?: string; rate?: string; fileId?: string; noteDate?: string; itemId?: string } = {}) => run(async (ctx) => postSupplierCredit(ctx, {
    supplierId: at.supplierId, businessDate: DATE, noteNumber, noteDate: o.noteDate ?? DATE, fileId: o.fileId ?? await file(),
    lines: [{ itemId: o.itemId ?? at.itemId, qty: quantityString().parse(o.qty ?? '2'), rate: unitPriceString().parse(o.rate ?? '1000') }] }), at.staff);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : String(e)));

  // ADR-006's hand-worked figure: 2 motors at 1,000.00 with 5% GST in the company's state is 2,000.00 and 50.00 + 50.00 tax, so the
  // credit is 2,100.00: Dr Creditors 2,100.00, Cr Cost of Goods Sold 2,000.00, Cr Input CGST 50.00 and Input SGST 50.00.
  it('books Dr Creditors, Cr Cost of Goods Sold and the input GST reversed', async () => {
    const at = await setup();
    const { id, total } = await book(at, `CN/${tag()}`);
    expect(total).toBe('2100.00');
    const lines = await run(async (ctx) => {
      const page = await journalPage(ctx, { limit: 100, filter: { from: DATE, to: DATE, kind: 'supplier_credit' } });
      const entry = page.items.find((e) => e.source.id === id)?.id ?? '';
      return (await journalEntryById(ctx, { id: entry })).lines.map((l) => `${l.account.name} ${l.debit} ${l.credit}`).sort();
    }, at.staff);
    expect(lines).toEqual(['Cost of Goods Sold 0.00 2000.00', 'Creditors 2100.00 0.00', 'Input CGST 0.00 50.00', 'Input SGST 0.00 50.00']);
    // Its tax is in the GST returns' inward lines as a reduction (sign -1), the whole of it as credit.
    const g = (await pool.query<{ sign: number; cgst: string; credit_cgst: string }>(
      "select sign, cgst, credit_cgst from radcore.gst_inward_lines where document_table = 'supplier_credits' and document_id = $1", [id])).rows;
    expect(g).toEqual([{ sign: -1, cgst: '50.00', credit_cgst: '50.00' }]);
    // A payable credit with its supplier, so accounts can apply it to a bill.
    expect((await su.query("select 1 from radcore.allocatable_documents where document_table = 'supplier_credits' and kind = 'credit'")).rowCount).toBe(1);
  });

  // D-108: a supplier's credit note is a minus row of the purchase register, under its own number and date.
  it('is a minus row of the purchase register', async () => {
    const at = await setup();
    const number = `CN/${tag()}`;
    const { id } = await book(at, number);
    const { rows } = await run((ctx) => purchaseRegister(ctx, { from: DATE, to: DATE }), at.staff);
    expect(rows.filter((x) => x.id === id).map((x) => [x.kind, x.supplierNumber, x.supplierDate, x.number, x.total]))
      .toEqual([['credit_note', number, DATE, null, '-2100.00']]);
  });

  // RAD-275: what hasn't been applied to a bill shows on the supplier's To pay page, under its own number.
  it('is listed on the supplier’s To pay page as credit not used', async () => {
    const at = await setup();
    const number = `CN/${tag()}`;
    const { id } = await book(at, number);
    expect((await run((ctx) => toPayParty(ctx, { id: at.supplierId }), at.staff)).credits)
      .toEqual([{ table: 'supplier_credits', id, entryNumber: expect.any(String) as unknown, number, date: DATE, amount: '2100.00', left: '2100.00' }]);
  });

  // RAD-275: onto a bill brought from Vyapar, in part, with the server's refusals for a credit, and undone once.
  it('applies to an opening bill and undoes once, refusing more than either side holds and another supplier’s bill', async () => {
    const at = await setup();
    const { id } = await book(at, `CN/${tag()}`);
    const opening = async (supplierId: string, total: string) => {
      let billId = '';
      await asSu(async (c) => {
        billId = (await c.query<{ id: string }>(`insert into radcore.opening_bills (party_id, business_date, number, document_date, total, due_date, place_of_supply)
          values ($1, '2026-04-10', $2, '2026-02-15', $3, '2026-03-15', '27') returning id`, [supplierId, `VY-${tag()}`, total])).rows[0]?.id ?? '';
      });
      const amount = moneyString().parse(total);
      await run((ctx) => postEntry(ctx, { kind: 'opening', businessDate: '2026-04-10', source: { table: 'opening_bills', id: billId },
        lines: [{ account: { system: 'sales' }, debit: amount }, { account: { system: 'creditors' }, partyId: supplierId, credit: amount }] }), at.staff);
      return billId;
    };
    const small = await opening(at.supplierId, '100.00');
    const large = await opening(at.supplierId, '5000.00');
    const theirs = await opening((await setup()).supplierId, '100.00');
    const apply = (documentId: string, amount: string) => run((ctx) => applyCredit(ctx, { creditTable: 'supplier_credits', creditId: id,
      documentTable: 'opening_bills', documentId, amount: moneyString().parse(amount), businessDate: DATE }), at.staff);
    // The database says these at commit, by name; the route's dbErrors turns each into the screen's code.
    const rule = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e as { cause?: { constraint?: string } }).cause?.constraint);
    expect([await rule(apply(large, '2100.01')), await rule(apply(small, '100.01')), await rule(apply(theirs, '1'))])
      .toEqual(['credit_application_exceeds_credit', 'credit_application_exceeds_document', 'credit_application_party_mismatch']);
    const { id: applied } = await apply(small, '40');
    const left = async () => (await run((ctx) => toPayParty(ctx, { id: at.supplierId }), at.staff)).credits[0]?.left;
    const undo = () => run((ctx) => reverseCreditApplication(ctx, { id: applied, businessDate: DATE, reason: 'Applied in error' }), at.staff);
    expect([await left(), await rule(undo()), await left(), await rule(undo())]).toEqual(['2060.00', 'ok', '2100.00', 'ux_credit_applications_reverses']);
  });

  it('reverses IGST from a supplier in another state, and no GST from one with no GSTIN', async () => {
    const other = await setup({ state: '29' });
    const a = await book(other, `CN/${tag()}`);
    expect((await pool.query<{ igst: string; cgst: string }>('select igst, cgst from radcore.supplier_credits where id = $1', [a.id])).rows[0])
      .toEqual({ igst: '100.00', cgst: '0.00' });
    const plain = await setup({ registered: false });
    expect((await book(plain, `CN/${tag()}`)).total).toBe('2000.00');
  });

  it('keeps a supplier’s note number unique, whatever its case', async () => {
    const at = await setup();
    const n = `CN/${tag()}`;
    await book(at, n);
    expect(await code(book(at, ` ${n.toLowerCase()} `))).not.toBe('ok');
    // The same number is a new note in the next financial year, as a bill's is.
    expect(await code(book(at, n, { noteDate: '2027-04-05' }))).toBe('ok');
  });

  it('wants the note’s own file, a supplier, and a ready file of the right kind', async () => {
    const at = await setup();
    expect(await code(book(at, `CN/${tag()}`, { fileId: await file('purchase_bill') }))).toBe('wrong_file_kind');
    const nobody = { ...at, supplierId: randomUUID() };
    expect(await code(book(nobody, `CN/${tag()}`))).toBe('unknown_party');
    expect(await code(book(at, `CN/${tag()}`, { itemId: randomUUID() }))).toBe('unknown_item');
  });
});
