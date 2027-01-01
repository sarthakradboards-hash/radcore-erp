// Test round only, never merged (radcore-erp#1103): a day's entries read in the order they were saved, across pages. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { dec, formatMoney, indiaDate, roundMoney } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { as, call, enc, main, narrow, today } from './o3.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 300_000 });
const u = randomUUID().slice(0, 5).toUpperCase(), yesterday = indiaDate(new Date(Date.now() - 86_400_000)), N = 64;
const say = (what: string, v: unknown) => console.log(`O1103 ${what} => ${JSON.stringify(v)}`);
type Line = { journalLineId: string; entryId: string; entryNumber: string; businessDate: string; debit: string; credit: string; balance: string };
type Book = { items: Line[]; next: string | null; opening: string; closing: string };

test('1103 the ledgers, the bank book and the day book read a day in the order it was saved', async ({ page, baseURL }) => {
  await openYearFor(yesterday); await openYearFor(today); const { api: r } = await as(page, baseURL!, 'admin');
  const partyId = (await call<{ id: string }>(r, 'post', '/parties', { name: `E party ${u}`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Test Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
  const bank = (await call<{ items: { id: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${enc({})}`)).items.find((a) => !a.cash)!.id;
  // 64 receipts one after another, each its own amount, a cancelled one and a refund among them; then, last of all, two dated yesterday.
  const want: string[] = [], ids: string[] = []; // debits of the bank, credits as minus
  for (let i = 1; i <= N; i++) {
    const amount = `${1000 + i * 7}.25`, { id } = await call<{ id: string }>(r, 'post', '/payments', { kind: 'receipt', partyId, businessDate: today, amount, accountId: bank }); ids.push(id); want.push(amount);
    if (i === 20) { await call(r, 'post', `/payments/${id}/cancel`, { id, businessDate: today, reason: 'E2E: bounced' }); want.push(`-${amount}`); }
    if (i === 40) { await call(r, 'post', '/payments', { kind: 'refund', partyId, businessDate: today, amount: '11.50', accountId: bank, refundOf: id }); want.push('-11.50'); }
  }
  for (const amount of ['501.00', '502.00']) await call(r, 'post', '/payments', { kind: 'receipt', partyId, businessDate: yesterday, amount, accountId: bank }); const all = ['501.00', '502.00', ...want];
  const of = (l: { debit: string; credit: string }) => roundMoney(dec(l.debit).minus(l.credit)), flip = (xs: string[]) => xs.map((x) => roundMoney(dec('0').minus(x)));
  const read = async (path: string, filter: object, limit: number) => { const items: Line[] = []; let next: string | null = null, first: Book | undefined, pages = 0; do { const p: Book = await call<Book>(r, 'get', `/reports/${path}?input=${enc({ filter, limit, ...(next === null ? {} : { after: next }) })}`); first ??= p; items.push(...p.items); next = p.next; pages++; } while (next !== null); return { items, pages, opening: first.opening, closing: first.closing }; };
  const range = { from: yesterday, to: today }, orders: Record<string, string[]> = {};
  const books = [['party-ledger', { partyId, ...range }, flip(all)], ['ledger', { accountId: bank, ...range }, all], ['cash-book', { accountId: bank, ...range }, all]] as const;
  for (const [path, filter, expected] of books) for (const limit of [5, 7, 50, 100]) {
    const b = await read(path, filter, limit), mine = b.items.filter((l) => expected.includes(of(l))); expect(new Set(b.items.map((l) => l.journalLineId)).size, `${path} ${limit}: none twice`).toBe(b.items.length); expect(mine.map(of), `${path}, ${limit} a page`).toEqual(expected);
    let run = dec(b.opening); for (const l of b.items) { run = run.plus(l.debit).minus(l.credit); expect(l.balance, `${path} ${limit} ${l.entryNumber}`).toBe(roundMoney(run)); } expect(roundMoney(run)).toBe(b.closing); orders[path] = mine.map((l) => l.entryId); if (limit === 50) say(path, [b.items.length, b.pages, b.opening, b.closing]);
  }
  expect(orders['ledger']).toEqual(orders['party-ledger']); expect(orders['cash-book']).toEqual(orders['party-ledger']);
  const day = async (limit: number) => { const got: string[] = []; let next: string | null = null; do { const p: { items: { entryId: string }[]; next: string | null } = await call(r, 'get', `/reports/day-book?input=${enc({ filter: range, limit, ...(next === null ? {} : { after: next }) })}`); got.push(...p.items.map((e) => e.entryId)); next = p.next; } while (next !== null); expect(new Set(got).size).toBe(got.length); return got.filter((x) => orders['ledger']!.includes(x)); };
  for (const limit of [6, 50]) expect(await day(limit), `day book, ${limit} a page`).toEqual(orders['ledger']);

  // On the pages, with "Show more" pressed until it's all there.
  const whole = async (path: string, n: number) => { await page.goto(path); const rows = main(page).locator('tbody tr'); await expect(rows.first()).toBeVisible(); const more = main(page).getByRole('button', { name: /show more/i }); for (let i = 0; i < 8 && await rows.count() < n; i++) { const had = await rows.count(); await more.click(); await expect.poll(() => rows.count()).toBeGreaterThan(had); } return rows; };
  const links = (p: Page) => main(p).locator('tbody a[href^="/accounts/journal/"]').evaluateAll((xs) => xs.map((x) => x.getAttribute('href')!.split('/').pop()!));
  for (const [path, who] of [['party-ledger', `partyId=${partyId}`], ['ledger', `accountId=${bank}`], ['cash-book', `accountId=${bank}`]] as const) {
    const rows = await whole(`/accounts/reports/${path}?${who}&from=${yesterday}&to=${today}`, all.length); expect((await links(page)).filter((x) => orders['ledger']!.includes(x)), `${path} on the page`).toEqual(orders['ledger']);
    const b = await read(path, { [who.split('=')[0]!]: who.split('=')[1]!, ...range }, 100); expect(await rows.evaluateAll((xs) => xs.map((x) => x.querySelector('td:last-child')!.textContent!.trim()))).toEqual(b.items.map((l) => formatMoney(l.balance))); if (path === 'cash-book') await narrow(page);
  }
  await whole(`/accounts/reports/day-book?from=${yesterday}&to=${today}`, all.length * 2); expect((await links(page)).filter((x) => orders['ledger']!.includes(x)), 'day book on the page').toEqual(orders['ledger']);
  // An address kept from before the change can't break the page: an old page key is refused or read, never a fault.
  const stale = Buffer.from(JSON.stringify({ date: today, id: randomUUID() })).toString('base64url'), res = await r.get(`/api/reports/ledger?input=${enc({ filter: { accountId: bank, ...range }, limit: 5, after: stale })}`); say('an old page key', [res.status(), (await res.text()).slice(0, 120)]); expect(res.status()).toBeLessThan(500);
});
