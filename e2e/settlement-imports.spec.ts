// RAD-201 (ADR-013 §8): a card machine's and the store's settlement files, in a real browser's session, the real API and worker.
// The import has no screen of its own yet: the files go the way the app sends any statement (bucket, confirm, import) and the
// held list is the screen. Synthetic references and amounts only. What is booked is read back from the journal, not the screen.
import { randomUUID } from 'node:crypto';
import { formatDate, indiaDate } from '@radcore/lib-common';
import { type APIRequestContext } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.describe.configure({ mode: 'serial', timeout: 180_000 });
test.use({ storageState: stateFor('accounts'), expectedStatuses: [409, 422] });

const today = indiaDate(new Date());
const R = randomUUID().slice(0, 6).toUpperCase();
const ORIGIN = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
const ref = (s: string) => `E2E-${s}-${R}`;
let api: APIRequestContext;

type Imp = { status: string; booked: number | null; held: number | null; present: number | null; refusals: { row: number; column: string; message: string }[] };

async function post<T>(path: string, data: unknown): Promise<{ status: number; body: T }> {
  const res = await api.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: ORIGIN } });
  return { status: res.status(), body: (await res.json()) as T };
}
async function get<T>(path: string, input: unknown): Promise<T> {
  const res = await api.get(`/api${path}?input=${enc(input)}`);
  expect(res.status(), `get ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

/** The report as the app takes any statement: presigned post to the bucket, confirm, then the import once the worker has checked the file. */
async function importReport(source: 'card' | 'shopify', csv: string): Promise<Imp> {
  const start = await post<{ id: string; url: string; fields: Record<string, string> }>('/files/statement', { filename: `${source}.csv`, contentType: 'text/csv' });
  expect(start.status).toBe(200);
  const form = new FormData();
  for (const [k, v] of Object.entries(start.body.fields)) form.append(k, v);
  form.append('file', new Blob([csv], { type: 'text/csv' }));
  expect((await fetch(start.body.url, { method: 'POST', body: form })).ok).toBe(true);
  expect((await post(`/files/statement/${start.body.id}/confirm`, {})).status).toBe(200);
  let id = '';
  await expect.poll(async () => {
    const r = await post<{ id: string }>('/sales/settlement-imports', { fileId: start.body.id, source });
    if (r.status === 200) id = r.body.id;
    return r.status;
  }, { timeout: 60_000 }).toBe(200); // 409 until the worker has checked the file
  let done!: Imp;
  await expect.poll(async () => { done = await get<Imp>(`/sales/settlement-imports/${id}`, { id }); return done.status; }, { timeout: 60_000 }).not.toBe('queued');
  return done;
}

/** The entry a payout was booked as, found by the reason it carries (`<kind> payout <reference>`), or null. */
async function booked(reason: string) {
  const { items } = await get<{ items: { id: string; kind: string }[] }>('/journal', { filter: { from: today, to: today, kind: 'manual' }, limit: 100 });
  for (const e of items) {
    const one = await get<{ reason: string | null; lines: { account: { name: string }; debit: string; credit: string }[] }>(`/journal/${e.id}`, { id: e.id });
    if (one.reason === reason) return one.lines.map((l) => `${l.account.name} ${l.debit !== '0.00' ? `Dr ${l.debit}` : `Cr ${l.credit}`}`);
  }
  return null;
}

test.beforeAll(async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ storageState: stateFor('accounts'), baseURL: baseURL! });
  api = ctx.request;
  await openYearFor(today);
});
test.afterAll(async () => { await api?.dispose(); });

test('a card machine file and a store payout file: what is booked, what is held, and held ones closed on the bank page', async ({ page }) => {
  const header = 'reference,date,net,fee';
  const card = [header, `${ref('C1')},${today},1000.00,20.00`, `${ref('C2')},${today},0.00,0.00`].join('\n');
  const first = await importReport('card', card);
  expect(first).toMatchObject({ status: 'imported', booked: 1, held: 1, present: 0 });
  // The same file again changes nothing: both are already taken.
  expect(await importReport('card', card)).toMatchObject({ status: 'imported', booked: 0, held: 0, present: 2 });
  const shop = await importReport('shopify', [header, `${ref('S1')},${today},500.00,10.00`, `${ref('S2')},${today},0.00,0.00`].join('\n'));
  expect(shop).toMatchObject({ status: 'imported', booked: 1, held: 1, present: 0 });

  // The money: the bank debited by the net, the fee an expense, the settlements account credited by both. The held ones booked nothing.
  expect(await booked(`Card machine payout ${ref('C1')}`)).toEqual(['Bank Dr 1000.00', 'Card Machine Fees Dr 20.00', 'Card settlements Cr 1020.00']);
  expect(await booked(`Shopify payout ${ref('S1')}`)).toEqual(['Bank Dr 500.00', 'Online Store Fees Dr 10.00', 'Shopify settlements Cr 510.00']);
  expect(await booked(`Card machine payout ${ref('C2')}`)).toBeNull();
  expect(await booked(`Shopify payout ${ref('S2')}`)).toBeNull();

  // The held list shows both held ones, with the day they were paid and why.
  await page.goto('/accounts/bank');
  const table = page.getByRole('table', { name: 'Held payouts' });
  const row = (r: string) => table.getByRole('row').filter({ hasText: r });
  await expect(row(ref('C2'))).toContainText(formatDate(today));
  await expect(row(ref('C2'))).toContainText('The payout paid nothing into the bank');
  await expect(row(ref('S2'))).toBeVisible();
  await expect(table).not.toContainText(ref('C1'));

  // Closing one: a reason is asked, the box says it's done and focus goes to the status line.
  await page.getByRole('button', { name: `Close payout ${ref('C2')}` }).click();
  await page.getByRole('dialog').getByLabel('Reason').fill('E2E: booked by hand');
  await page.getByRole('dialog').getByRole('button', { name: 'Close payout', exact: true }).click();
  await expect(row(ref('C2'))).toHaveCount(0);
  const line = page.locator('section[aria-labelledby="held-payouts-h"] [role="status"][tabindex="-1"]');
  await expect(line).toHaveText('Payout closed');
  await expect(line).toBeFocused();
  expect(await booked(`Card machine payout ${ref('C2')}`)).toBeNull(); // closing books nothing

  // Closed by someone else while the box is open: the box says so, and Escape leaves focus on the status line, not lost.
  await page.getByRole('button', { name: `Close payout ${ref('S2')}` }).click();
  const [open] = await get<{ items: { id: string; reference: string }[] }>('/bank/held-payouts', {}).then((r) => r.items.filter((i) => i.reference === ref('S2')));
  expect((await post(`/bank/held-payouts/${open!.id}/close`, { id: open!.id, reason: 'E2E: closed elsewhere' })).status).toBe(200);
  await page.getByRole('dialog').getByLabel('Reason').fill('E2E: too late');
  await page.getByRole('dialog').getByRole('button', { name: 'Close payout', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('already closed');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(line).toBeFocused();
  await expect(row(ref('S2'))).toHaveCount(0);
});

test('a report with a wrong amount is refused whole: the row is named and nothing is booked', async () => {
  const good = ref('R1');
  const res = await importReport('card', ['reference,date,net,fee', `${good},${today},300.00,5.00`, `${ref('R2')},${today},12x,0.00`].join('\n'));
  expect(res.status).toBe('refused');
  expect(res.refusals).toEqual([expect.objectContaining({ row: 3, column: 'net' })]);
  expect(await booked(`Card machine payout ${good}`)).toBeNull(); // the good row waits with the bad one
});
