// The unit page's journeys (RAD-273), run inside flow-02 on the unit it sold: the file is its own only for its length.
import { writeFileSync } from 'node:fs';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { formatDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedReadyFile, seedRole } from './people.ts';

type Sold = {
  run: { itemId: string; invoicePath: string; deliveryPath: string };
  u: string; BUYER: string; SOLD: string; CHASSIS: string[];
  api: <T>(request: APIRequestContext, method: 'get' | 'post' | 'put', path: string, data?: unknown) => Promise<T>;
  fact: (page: Page, term: string) => Locator;
  heading: (page: Page) => Locator;
  today: () => string;
};

/** Pairs of texts in one card or row whose boxes cross; a screen reader's hidden names don't count. */
const overlaps = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.unit-rows tbody tr, .kit-card')].flatMap((card) => {
  const texts: { text: string; r: DOMRect }[] = [];
  const walk = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) {
    const text = n.textContent ?? '';
    if (text.trim() === '' || n.parentElement?.closest('.unit-label') !== null) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    texts.push(...Array.from(range.getClientRects(), (r) => ({ text, r })));
  }
  const cross = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2;
  return texts.flatMap((a, i) => texts.slice(i + 1).filter((b) => cross(a.r, b.r)).map((b) => `${a.text} / ${b.text}`));
}));

export function unitPageTests({ run, u, BUYER, SOLD, CHASSIS, api, fact, heading, today }: Sold): void {
  let unitPath = '';

  test('search finds the sold unit by its chassis number; its page shows the sale, the warranty and its job', async ({ page }) => {
    const r = page.request;
    const { id: typeId } = await api<{ id: string }>(r, 'post', '/service/product-types', { name: `Journey type ${u}` });
    await api(r, 'put', `/service/models/${run.itemId}`, { productTypeId: typeId, warrantyMonths: 12 });
    const parties = await api<{ items: { id: string; name: string }[] }>(r, 'post', '/parties/find', { filter: { search: BUYER }, limit: 50 });
    const job = await api<{ number: string }>(r, 'post', '/jobs', { partyId: parties.items.find((p) => p.name === BUYER)!.id, customer: null,
      itemId: run.itemId, modelText: null, productTypeId: null, serialNo: SOLD, colour: null, issue: `Journey fault ${u}`, note: null, itemsLeft: [],
      warranty: 'warranty', warrantyReason: null, photoIds: [], customerSignatureId: await seedReadyFile('job_signature'),
      receiverSignatureId: await seedReadyFile('job_signature') });

    await page.goto('/');
    await page.getByRole('button', { name: 'Find', exact: true }).click();
    const found = page.getByRole('dialog', { name: 'Search' });
    await found.getByRole('searchbox').fill(CHASSIS[0]!);
    await found.locator('a[href^="/stock/units/"]').click();
    await expect(heading(page)).toHaveText(`Unit ${SOLD}`);
    await expect(fact(page, 'Owner')).toHaveText(BUYER);
    await expect(fact(page, 'Sale date')).toHaveText(formatDate(today()));
    await expect(fact(page, 'Warranty')).toContainText('Under warranty until');
    await expectAccessible(page);
    // At each width nothing scrolls sideways, the jobs table included, and each date (sale, warranty, trail, job) sits on
    // one line: a broken inline box would have two rectangles.
    // The longest stage word, so the table is measured at its widest.
    await page.route('**/api/service/units/**', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { jobs: { status: string }[] };
      body.jobs[0]!.status = 'approval';
      await route.fulfill({ response: res, json: body });
    });
    await page.reload();
    await expect(page.getByText('Waiting for approval')).toBeVisible();
    const dates = page.locator('.kit-date');
    await expect(page.getByRole('table', { name: 'Service jobs' })).toBeVisible();
    await expect(fact(page, 'Warranty').locator('.kit-date')).toHaveCount(1);
    for (const width of [1024, 768, 360, 320]) {
      await page.setViewportSize({ width, height: 640 });
      const wide = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.unit-rows .kit-table-scroll')]
        .map((e) => e.scrollWidth - e.clientWidth).filter((over) => over > 0));
      expect(wide, `sideways at ${width}`).toEqual([]);
      expect(await dates.evaluateAll((all) => all.filter((d) => d.getClientRects().length !== 1).map((d) => d.textContent)), `split at ${width}`).toEqual([]);
      if (width === 320) expect(await overlaps(page), 'texts printed over each other').toEqual([]);
    }
    await page.setViewportSize({ width: 1280, height: 720 });

    // A returned unit (the read says it is with no customer): its old delivery is still one click away for a full-access reader.
    const reads = '**/api/service/units/**';
    await page.unroute(reads);
    await page.route(reads, async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...((await res.json()) as object), sale: null } });
    });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Sale and warranty' })).toBeVisible();
    await expect(fact(page, 'Owner')).toHaveCount(0);
    await expect(page.getByRole('table', { name: /^Trail/ }).getByRole('row', { name: /Delivered/ }).getByRole('link')).toHaveCount(1);
    await page.unroute(reads);
    await page.reload();

    const unit = page.url();
    unitPath = new URL(unit).pathname;
    writeFileSync('e2e/unit-shot.json', JSON.stringify({ path: unitPath, unsold: CHASSIS[1] }));
    await fact(page, 'Invoice').getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`${run.invoicePath}$`));
    await page.goto(unit);
    await page.getByRole('table', { name: 'Service jobs' }).getByRole('link', { name: job.number }).click();
    await expect(page).toHaveURL(/\/workshop\/jobs\/[0-9a-f-]{36}$/);
  });

  test('a person without sales access sees no buyer and no way into the sale', async ({ browser, baseURL }) => {
    await seedRole('unit_stock_only', 'E2E sees stock only', ['session:read', 'stock:read']);
    const signedIn = await apiSignIn(baseURL!, (await seedPerson('unit_stock_only')).email);
    const context = await browser.newContext({ storageState: await signedIn.storageState(), baseURL: baseURL! });
    try {
      const page = await context.newPage();
      await page.goto(unitPath);
      await expect(fact(page, 'Owner')).toHaveText('You don’t have the right to see who bought it');
      const delivered = page.getByRole('table', { name: /^Trail/ }).getByRole('row', { name: /Delivered/ });
      await expect(delivered).toBeVisible();
      await expect(delivered.getByRole('link')).toHaveCount(0);
      await expect(page.getByText(BUYER)).toHaveCount(0);
      const refused = await context.request.get(`/api${run.deliveryPath}`);
      expect(refused.status()).toBe(403);
      expect(await refused.text()).not.toContain(BUYER);
    } finally {
      await context.close();
      await signedIn.dispose();
    }
  });
}
