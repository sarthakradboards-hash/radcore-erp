// Throwaway (RAD-272): pictures of Approvals, for the DO NOT MERGE draft only. Runs after the approvals specs, which leave
// requests waiting.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import pg from 'pg';
import { apiSignIn, seedPerson, seedRole } from './people.ts';

const OUT = fileURLToPath(new URL('./test-results/shots', import.meta.url));

test('pictures', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const db = new pg.Client({ connectionString: process.env['E2E_SEED_DATABASE_URL']! });
  await db.connect();
  const all = (await db.query<{ permission: string }>('select distinct permission from radcore.role_grants')).rows.map((r) => r.permission);
  await db.end();
  await seedRole('look_all', 'E2E look', all);
  const state = async (role: string, name: string) => {
    const api = await apiSignIn(baseURL!, (await seedPerson(role, { name })).email);
    const s = await api.storageState();
    await api.dispose();
    return s;
  };
  await seedRole('look_stock', 'E2E stock look', ['session:read', 'stock:approve', 'stock:read']);
  const look = await state('look_all', 'Test Person');
  const none = await state('look_stock', 'Test Stock');
  // One cash receipt past the limit, so a cash row waits too.
  const r = await apiSignIn(baseURL!, (await seedPerson('admin', { name: 'Test Cashier' })).email);
  const send = async (path: string, data: unknown) => (await r.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID() } })).json();
  const party = await send('/parties', { name: 'Test Customer With A Rather Long Trading Name', kinds: ['customer'], gstin: null, pan: null, composition: false,
    stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null }) as { id: string };
  const accounts = await (await r.get(`/api/money-accounts?input=${encodeURIComponent('{}')}`)).json() as { items: { id: string; cash: boolean }[] };
  await send('/payments', { kind: 'receipt', partyId: party.id, businessDate: indiaDate(new Date()), amount: '250000.00', accountId: accounts.items.find((a) => a.cash)!.id });
  await r.dispose();
  mkdirSync(OUT, { recursive: true });
  const wide: string[] = [];
  for (const [size, colorScheme, width, height] of [['1366', 'light', 1366, 768], ['360', 'light', 360, 740], ['320', 'light', 320, 640],
    ['1366-dark', 'dark', 1366, 768], ['360-dark', 'dark', 360, 740], ['320-dark', 'dark', 320, 640]] as const) {
    for (const [who, storageState] of [['', look], ['-nothing', none]] as const) {
      const context = await browser.newContext({ storageState, colorScheme, viewport: { width, height }, baseURL: baseURL! });
      // The app is light unless chosen otherwise (lib/theme.ts), whatever the device says.
      await context.addInitScript((theme) => localStorage.setItem('radcore-theme', theme), colorScheme);
      // GitHub's machine has no bold in its default font; show the pages in one that has, so weights can be judged.
      await context.addInitScript(() => addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('--font-sans', '"Liberation Sans", sans-serif')));
      const page = await context.newPage();
      const shoot = async (name: string) => {
        await page.waitForLoadState('networkidle');
        await page.screenshot({ path: `${OUT}/${name}${who}-${size}.png` });
        await page.screenshot({ path: `${OUT}/${name}${who}-full-${size}.png`, fullPage: true });
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (over > 0) wide.push(`${name}${who} ${size}: ${over}px`);
      };
      await page.goto('/approvals');
      await shoot('approvals');
      if (who === '') {
        for (const [name, table] of [['review-cash', 'Cash payments over the limit to approve'], ['review-price', 'Price changes to approve'],
          ['review-bill', 'Purchase bills to approve']] as const) {
          const review = page.getByRole('table', { name: table }).getByRole('button', { name: /^Review: / }).first();
          if (await review.count() === 0) continue;
          await review.click();
          await shoot(name);
        }
      }
      await context.close();
    }
  }
  writeFileSync(`${OUT}/overflow.txt`, wide.join('\n') || 'none');
});
