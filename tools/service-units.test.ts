// RAD-273 on a real PostgreSQL, as the app login: a unit's page from GET /service/units/:id (its sale, warranty and jobs,
// each only to who may read it) and the search finding a unit by serial or chassis number. Sales rows are written in
// replica role, which skips the sales tables' own rules; they aren't under test here. Each test makes its own rows.
import { randomUUID } from 'node:crypto';
import { maskOutput, piiPlan, sightOf } from '@radcore/lib-common';
import { jobDevice, searchAll, unitList, unitTrail } from '@radcore/lib-service';
import { getServiceUnit, registerRider } from '@radcore/lib-service/contract';
import { describe, expect, it } from 'vitest';
import { coveredUntil, warrantyFor } from '../packages/lib-service/src/services/jobs.ts';
import { person, serviceWorld, superUrl, tag, url, viaRoute } from './service-world.ts';

it('covers to the day before the anniversary, and the next day not', () => {
  for (const [soldOn, months, last] of [['2025-12-05', 12, '2026-12-04'], ['2026-01-31', 1, '2026-02-27'], ['2026-03-31', 6, '2026-09-29']] as const) {
    expect(coveredUntil(soldOn, months)).toBe(last);
    expect([warrantyFor(soldOn, months, last), warrantyFor(soldOn, months, new Date(Date.parse(last) + 86_400_000).toISOString().slice(0, 10))])
      .toEqual(['warranty', 'out_of_warranty']);
  }
});

describe.skipIf(!url || !superUrl)('a unit’s page and its search', { timeout: 60_000 }, () => {
  const all = person(['stock:read', 'sales:read', 'jobs:read', 'jobs:intake']);
  const { su, run, sys, item } = serviceWorld(all);
  const read = (id: string, as = all) => run((ctx) => viaRoute(getServiceUnit, ctx, { id }), as);
  const one = async (text: string, values: unknown[]) => (await sys(text, values)).rows[0].id as string;
  async function replica(fn: () => Promise<void>) {
    await su.query('set session_replication_role = replica');
    try {
      await fn();
    } finally {
      await su.query('set session_replication_role = origin');
    }
  }

  /** A unit of a new model (`months` of warranty, or no model row), with a chassis number, delivered to a new customer
   * unless `state` is 'ours', and billed on each of `invoices`. */
  async function unit({ state = 'customer', months = 12, invoices = [] }:
    { state?: 'customer' | 'ours'; months?: number | null; invoices?: { on: string; status: 'posted' | 'cancelled' }[] } = {}) {
    const itemId = await item('Scooter');
    if (months !== null) {
      const type = await one('insert into radcore.product_types (name) select $1 from p returning id', [`Type ${tag()}`]);
      await sys('insert into radcore.service_models (item_id, product_type_id, warranty_months) select $1, $2, $3 from p', [itemId, type, months]);
    }
    const name = `Buyer ${tag()}`;
    const party = await one("insert into radcore.parties (name, customer, state_code) select $1, true, '27' from p returning id", [name]);
    const [serialNo, chassisNo, lineId, deliveryId, unitId] = [`SN-${tag()}`, `CH-${tag()} ${tag()}`, randomUUID(), randomUUID(), randomUUID()];
    const owner = `user:${randomUUID()}`;
    const delivery = `DN-${tag()}`;
    const billed: { id: string; number: string }[] = [];
    await replica(async () => {
      await sys(`insert into radcore.deliveries (id, order_id, party_id, location_id, business_date, status, number, owner, created_by, updated_by)
        select $1, $2, $3, $4, '2026-04-01', 'posted', $5, $6, $6, $6 from p`, [deliveryId, randomUUID(), party, randomUUID(), delivery, owner]);
      await sys(`insert into radcore.delivery_lines (id, delivery_id, line_no, order_line_id, item_id, qty, picks, created_by, updated_by)
        select $1, $2, 1, $3, $4, 1, '[]', $5, $5 from p`, [lineId, deliveryId, randomUUID(), itemId, owner]);
      for (const i of invoices) {
        const number = `INV-${tag()}`;
        const id = await one(`insert into radcore.invoices (party_id, business_date, owner, status, created_by, updated_by, number, issuer_gstin, place_of_supply, cancel_entry_id)
          select $1, $2, $3, $4, $3, $3, $5, '27AAAAA0000A1Z5', '27', $6 from p returning id`, [party, i.on, owner, i.status, number, i.status === 'cancelled' ? randomUUID() : null]);
        await sys(`insert into radcore.invoice_lines (invoice_id, line_no, delivery_line_id, item_id, qty, rate, created_by, updated_by)
          select $1, 1, $2, $3, 1, 1, $4, $4 from p`, [id, lineId, itemId, owner]);
        if (i.status === 'posted') billed.push({ id, number });
      }
      await sys(`insert into radcore.units (id, item_id, serial_no, chassis_no, ownership, condition, location_id, sale_line_id, created_by, updated_by)
        select $1, $2, $3, $4, $5, 'new', $6, $7, $8, $8 from p`,
        [unitId, itemId, serialNo, chassisNo, state, state === 'ours' ? randomUUID() : null, state === 'ours' ? null : lineId, owner]);
    });
    // Removed after, so no other file's lists meet documents with no order or place.
    const drop = () => replica(async () => {
      await sys('delete from radcore.units using p where id = $1', [unitId]);
      await sys('delete from radcore.invoice_lines using p where delivery_line_id = $1', [lineId]);
      await sys('delete from radcore.invoices using p where party_id = $1', [party]);
      await sys('delete from radcore.delivery_lines using p where id = $1', [lineId]);
      await sys('delete from radcore.deliveries using p where id = $1', [deliveryId]);
    });
    return { unitId, itemId, serialNo, chassisNo, party, name, owner, delivery, deliveryId, billed, drop };
  }

  it('shows the buyer, invoice, sale date and warranty, as the desk works them out, through a cancel and a new bill', async () => {
    const sold = await unit({ invoices: [{ on: '2026-04-02', status: 'cancelled' }, { on: '2026-04-05', status: 'posted' }] });
    try {
      const page = await read(sold.unitId);
      expect(page.sale).toMatchObject({ soldOn: '2026-04-05', hidden: false, customer: { id: sold.party, name: sold.name },
        invoice: sold.billed[0], delivery: { number: sold.delivery } });
      const desk = await run((ctx) => jobDevice(ctx, { serialNo: sold.serialNo }));
      expect([page.sale?.soldOn, page.warranty.status, page.warranty.until])
        .toEqual([desk.soldOn, desk.warranty === 'warranty' ? 'warranty' : 'out_of_warranty', '2027-04-04']);
    } finally {
      await sold.drop();
    }
  });

  it('says why there is no warranty: never sold or returned, not invoiced yet, or no months', async () => {
    const [ours, unbilled, none] = [await unit({ state: 'ours' }), await unit(), await unit({ months: null, invoices: [{ on: '2026-04-02', status: 'posted' }] })];
    try {
      expect(await read(ours.unitId)).toEqual({ sale: null, warranty: { status: 'none', until: null, why: 'not_sold' }, jobs: [], franchise: false, rider: null });
      expect(await read(unbilled.unitId)).toMatchObject({ sale: { soldOn: null, hidden: false, customer: { name: unbilled.name }, invoice: null },
        warranty: { status: 'none', until: null, why: 'not_invoiced' } });
      expect((await read(none.unitId)).warranty).toEqual({ status: 'none', until: null, why: 'no_months' });
      await expect(read(randomUUID())).rejects.toMatchObject({ code: 'not_found' });
    } finally {
      for (const u of [ours, unbilled, none]) await u.drop();
    }
  });

  it('keeps the buyer from someone who may not read that sale, and jobs to jobs:read and a technician’s own', async () => {
    const sold = await unit({ invoices: [{ on: '2026-04-02', status: 'posted' }] });
    const tech = person(['stock:read', 'jobs:read'], ['jobs:read']);
    const job = (technician: string | null) => one(`insert into radcore.jobs (number, status, model_text, issue, warranty, unit_id, technician_id)
      select $1, 'at_counter', 'Test model', 'no power', 'warranty', $2, $3 from p returning id`, [`J-${tag()}`, sold.unitId, technician]);
    try {
      const [theirs, other] = [await job(`user:${(tech as { userId: string }).userId}`), await job(null)];
      // An event's document is numbered only for who may read it (RAD-278).
      await replica(async () => {
        await sys(`insert into radcore.unit_events (unit_id, item_id, serial_no, kind, source_table, source_id, business_date)
          select $1, $2, $3, 'released', 'deliveries', $4, '2026-04-01' from p`, [sold.unitId, sold.itemId, sold.serialNo, sold.deliveryId]);
      });
      const numbers = async (as = all) => (await run((ctx) => unitTrail(ctx, { id: sold.unitId }), as)).events.map((e) => e.number);
      expect([await numbers(), await numbers(person(['stock:read']))]).toEqual([[sold.delivery], [null]]);
      // The units list names them the same way, and to nobody who may not read the sale (RAD-278).
      const named = async (as = all) => (await run((ctx) => unitList(ctx, { filter: { search: sold.serialNo, ownership: 'customer' }, limit: 5 }), as)).items.map((u) => u.customer);
      expect([await named(), await named(person(['stock:read']))]).toEqual([[sold.name], [null]]);
      for (const as of [person(['stock:read']), person(['stock:read', 'sales:read'], ['sales:read'])]) {
        const page = await read(sold.unitId, as);
        expect(page).toMatchObject({ sale: { soldOn: '2026-04-02', hidden: true, customer: null, invoice: null, delivery: null }, jobs: null });
        expect(JSON.stringify(page)).not.toContain(sold.name);
      }
      expect((await read(sold.unitId)).jobs?.map((j) => j.id).toSorted()).toEqual([theirs, other].toSorted());
      expect((await read(sold.unitId, tech)).jobs?.map((j) => j.id)).toEqual([theirs]);
    } finally {
      await replica(async () => { await sys('delete from radcore.unit_events using p where unit_id = $1', [sold.unitId]); });
      await sys('delete from radcore.jobs using p where unit_id = $1', [sold.unitId]);
      await sold.drop();
    }
  });

  it('records a franchise’s rider from its invoice’s date to today, shows them to units:register only, and drops them on a return', async () => {
    const sold = await unit({ invoices: [{ on: '2026-04-02', status: 'posted' }] });
    const staff = person(['stock:read', 'units:register']);
    const record = (boughtOn: string, name = 'Rider One') => run((ctx) => viaRoute(registerRider, ctx, { id: sold.unitId, name, phone: '9876500000', boughtOn }), staff)
      .then(() => 'ok', (e: { code: string }) => e.code);
    try {
      expect(await record('2026-04-03')).toBe('not_franchise_sale');
      // Frozen on the invoice: the party's own type changing later moves nothing.
      await replica(async () => { await sys('update radcore.invoices set to_franchise = true from p where party_id = $1', [sold.party]); });
      expect(await read(sold.unitId, staff)).toMatchObject({ franchise: true, warranty: { status: 'none', why: 'no_start' }, sale: { soldOn: '2026-04-02' } });
      expect([await record('2026-04-01'), await record('2099-01-01'), await record('2026-04-02'), await record('2026-04-03', 'Rider Two')])
        .toEqual(['rider_date', 'rider_date', 'ok', 'ok']);
      expect(await read(sold.unitId, staff)).toMatchObject({ franchise: true, rider: { name: 'Rider Two', phone: '+919876500000', boughtOn: '2026-04-03' } });
      expect(await sys('select sold_on::text, invoiced_on::text from radcore.v_unit_sales, p where unit_id = $1', [sold.unitId]))
        .toMatchObject({ rows: [{ sold_on: '2026-04-03', invoiced_on: '2026-04-02' }] });
      // Hidden by the handler, not the service: its mask, for someone without units:register.
      const shown = maskOutput(piiPlan(getServiceUnit.output)!, await read(sold.unitId), sightOf(['stock:read', 'sales:read'])).value;
      expect(JSON.stringify((shown as { rider: unknown }).rider)).not.toMatch(/Rider|98765/);
      expect(await read(sold.unitId, person(['stock:read']))).toMatchObject({ franchise: false, rider: null });
      // Returned: out on no sale line, so nobody's rider.
      await replica(async () => { await sys("update radcore.units set ownership = 'ours', sale_line_id = null, location_id = $2 from p where id = $1", [sold.unitId, randomUUID()]); });
      expect(await read(sold.unitId, staff)).toMatchObject({ franchise: false, rider: null });
      expect(await record('2026-04-03')).toBe('not_franchise_sale');
    } finally {
      await replica(async () => { await sys('delete from radcore.unit_riders using p where unit_id = $1', [sold.unitId]); });
      await sold.drop();
    }
  });

  it('is found by serial, chassis or its last digits, only with stock:read, and never by or with the customer', async () => {
    const sold = await unit();
    const found = async (q: string, as = all) => (await run((ctx) => searchAll(ctx, { q }), as)).hits.filter((h) => h.kind === 'unit');
    try {
      const bare = sold.chassisNo.replaceAll(/[\s-]/g, '').toLowerCase();
      for (const q of [sold.serialNo.toLowerCase(), sold.chassisNo, bare, sold.serialNo.slice(-5)]) {
        expect((await found(q)).map((h) => h.id)).toContain(sold.unitId);
      }
      expect(JSON.stringify(await found(sold.serialNo))).not.toContain(sold.name);
      expect(await found(sold.name)).toEqual([]);
      expect(await found(sold.serialNo.slice(-2))).toEqual([]);
      expect(await found('%%%')).toEqual([]);
      expect(await found('___')).toEqual([]);
      expect(await found(sold.serialNo, person(['items:read']))).toEqual([]);
    } finally {
      await sold.drop();
    }
  });
});
