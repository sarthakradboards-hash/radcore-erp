// RAD-277: on a phone or a tablet a job's card keeps its number and stage on the first line, and nothing is cut off,
// squeezed into the tick box's column or broken in two. Made-up jobs with long names, faked in the browser.
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const job = (n: number, status: string) => ({ id: `00000000-0000-4000-8000-00000000027${n}`, number: `S100${n}`, status,
  customer: 'Venkataraghavan Subramanian Iyer and Sons', model: 'Radboards Thunderbolt Long Range Dual Motor Edition', serialNo: null,
  issue: 'Charger port is loose and the display flickers when the brakes are pressed', warranty: 'out_of_warranty', receivedAt: '2026-12-31T00:15:00.000Z',
  clock: { kind: 'diagnosis', dueAt: '2026-12-23T00:15:00.000Z', leftMs: -691_200_000, allowedMs: 172_800_000, state: 'overdue' },
  daysOpen: { days: 10, band: 'amber' } });
const queue = { counts: [{ status: 'approval', n: 1 }, { status: 'diagnosis', n: 1 }], overdue: 2, jobs: [job(1, 'approval'), job(2, 'diagnosis')] };

function faults(scroll: Element, width: number): string[] {
  const found: string[] = scroll.scrollWidth > scroll.clientWidth ? [`swipes ${scroll.scrollWidth - scroll.clientWidth}px`] : [];
  for (const row of scroll.querySelectorAll('tbody tr')) {
    const edge = row.getBoundingClientRect().right + 1;
    for (const el of row.querySelectorAll('td, td *')) {
      const box = el.getBoundingClientRect();
      if (box.width > 1 && box.right > edge) found.push(`past the card: ${el.textContent}`);
    }
    for (const cell of row.querySelectorAll('td:not(.kit-pick)')) {
      const box = cell.getBoundingClientRect();
      if (box.width > 1 && box.width < 60) found.push(`squeezed: ${cell.textContent}`);
    }
    const top = (col: string) => row.querySelector(`[data-col="${col}"]`)!.getBoundingClientRect().top;
    // Below 360 px the stage has a line of its own, by the card's rule for every list.
    if (width >= 360 && Math.abs(top('number') - top('status')) > 12) found.push('the stage is not beside the number');
    if (top('customer') <= top('number')) found.push('the customer is not under the number');
  }
  return found;
}

for (const width of [320, 360, 390, 768]) {
  test(`job cards fit a ${width} px screen`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.route('**/api/jobs/queue*', (r) => r.fulfill({ json: queue }));
    await page.goto('/workshop/jobs');
    await expect(page.getByRole('link', { name: 'S1001' })).toBeVisible();
    expect(await page.locator('.kit-table-main .kit-table-scroll').first().evaluate(faults, width)).toEqual([]);
  });
}
