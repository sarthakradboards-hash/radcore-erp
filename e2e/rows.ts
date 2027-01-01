// Test round only: real rows for the screens the sample data leaves empty: leads in every stage, workshop jobs, employees. Made-up data.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { LEAD_STAGES } from '../packages/lib-crm/src/contract.ts';
import { expect, expectAccessible } from './fixtures.ts';
import { sql } from './o3.ts';
import { apiSignIn, seedPerson, seedReadyFile } from './people.ts';
export let r6 = randomUUID().slice(0, 6).toUpperCase();
export const LONG = 'Kalyanasundaram Venkataraghavan Enterprises and Sporting Goods Private Limited';
const phone = () => `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
export async function send<T>(api: APIRequestContext, method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const r = await api[method](`/api${url}`, { headers: { 'idempotency-key': randomUUID() }, data }); expect(r.status(), `${url} ${await r.text()}`).toBe(200); return (await r.json()) as T;
}
const may = (text: string, values: unknown[]) => sql(text, values, true).catch((e: unknown) => { console.log(`ROWS skipped: ${String(e).slice(0, 160)}`); });
export async function rows(baseURL: string) {
  r6 = randomUUID().slice(0, 6).toUpperCase(); // a second file in the same worker makes rows of its own
  const admin = await apiSignIn(baseURL, (await seedPerson('admin', { name: `Rows admin ${r6}` })).email), head = await apiSignIn(baseURL, (await seedPerson('service_head', { name: `Rows head ${r6}` })).email);
  try {
    for (const [n, stage] of LEAD_STAGES.entries()) for (const name of [`Asha ${r6} ${n}`, `Bela ${r6} ${n} ${LONG}`, `Chitra ${r6} ${n}`]) {
      const { id } = await send<{ id: string }>(admin, 'post', '/leads', { phone: phone(), name, source: 'manual' });
      if (stage !== 'new') await may('update radcore.leads set stage = $2 where id = $1', [id, stage]);
    }
    for (let n = 0; n < 12; n++) await sql('insert into radcore.employees (code, name, designation, active) values ($1, $2, $3, $4)', [`RW-${r6}-${n}`, n === 1 ? `Meera ${r6} ${LONG}` : `Meera ${r6} ${n}`, n === 1 ? 'Senior workshop and roadside assistance technician' : 'Technician', n < 10])
      .catch(async (e: unknown) => { console.log(`ROWS employee: ${String(e).slice(0, 200)}`); await sql('insert into radcore.employees (code, name) values ($1, $2)', [`RW-${r6}-${n}`, `Meera ${r6} ${n}`]); });
    const { id: categoryId } = await send<{ id: string }>(admin, 'post', '/item-categories', { name: `Rows scooters ${r6}` });
    const { id: itemId } = await send<{ id: string }>(admin, 'post', '/items', { sku: `RW-${r6}`, name: `Radboards Thunderbolt Long Range Dual Motor Edition ${r6}`, categoryId, hsn: '8711', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null });
    const { id: typeId } = await send<{ id: string }>(head, 'post', '/service/product-types', { name: `Rows type ${r6}` }); await send(head, 'put', `/service/models/${itemId}`, { productTypeId: typeId, warrantyMonths: 12 });
    const jobs: string[] = [];
    for (const [n, status] of ['diagnosis', 'diagnosis', 'approval', 'repair', 'parts', 'ready'].entries()) {
      const j = await send<{ id: string; number: string }>(head, 'post', '/jobs', { partyId: null, customer: { phone: phone(), name: n === 1 ? `Dev ${r6} ${LONG}` : `Dev ${r6} ${n}`, email: null, pincode: '411001', city: 'Pune' }, itemId, modelText: null, productTypeId: null,
        serialNo: `RW-${randomInt(10_000, 99_999)}-${n}`, colour: null, issue: 'Charger port is loose and the display flickers when the brakes are pressed', note: null, itemsLeft: [], warranty: 'non_warranty', warrantyReason: null, photoIds: [], customerSignatureId: await seedReadyFile('job_signature'), receiverSignatureId: await seedReadyFile('job_signature') });
      jobs.push(j.number); if (status !== 'diagnosis') await may('update radcore.jobs set status = $2 where id = $1', [j.id, status]);
    }
    return { jobs };
  } finally { await admin.dispose(); await head.dispose(); }
}
/** What a person would see wrong: the page sideways, a control cut or off the screen, or two controls on top of each other. */
export const faults = (page: Page, root = '#main') => page.evaluate((root) => {
  const out: string[] = [], over = document.documentElement.scrollWidth - document.documentElement.clientWidth; if (over > 0) out.push(`sideways ${over}`);
  const inside = (e: Element) => e.closest('.board, .kit-table-scroll, .record-tabs, .kit-tabs') !== null;
  const all = [...document.querySelectorAll<HTMLElement>(`${root} :is(a, button, input, select, textarea, h1, h2)`)].filter((e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && e.getBoundingClientRect().width > 2);
  // A save bar that stays at the screen's foot floats over a long form on purpose.
  const stuck = (e: HTMLElement) => { for (let p: HTMLElement | null = e; p; p = p.parentElement) if (/sticky|fixed/.test(getComputedStyle(p).position)) return true; return false; };
  const say = (e: HTMLElement) => `${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 30)}"`;
  for (const e of all) { const q = e.getBoundingClientRect(); if (!inside(e) && (q.right > innerWidth + 1 || q.left < -1)) out.push(`off: ${say(e)}`); if (/^(BUTTON|H1|H2)$/.test(e.tagName) && e.scrollWidth > e.clientWidth + 1) out.push(`cut: ${say(e)}`); }
  for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) { if (a.contains(b) || b.contains(a) || stuck(a) || stuck(b)) continue; const p = a.getBoundingClientRect(), q = b.getBoundingClientRect(); if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 2 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 2) out.push(`overlap: ${say(a)} / ${say(b)}`); }
  return out.slice(0, 12);
}, root);
/** Axe, light and dark, then back to light. */
export async function bothThemes(page: Page) { for (const t of ['dark', 'light']) { await page.evaluate((x) => { document.documentElement.dataset['theme'] = x; }, t); await expectAccessible(page); } }
