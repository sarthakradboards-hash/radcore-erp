// Test round only, never merged (RAD-277, #907): document numbers whole in the account, party and cash ledgers. Made-up data.
import { expect, test } from './fixtures.ts';
import { call, enc, main, seedSales, sql, today } from './o3.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test('907 ledgers: every document number in one piece', async ({ page, browser, baseURL, browserName }) => {
  test.setTimeout(240_000); const s = await seedSales(browser, baseURL!), r = page.request;
  const money = await call<{ items: { id: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${enc({})}`), cash = money.items.find((a) => a.cash)!.id;
  await call(r, 'post', '/payments', { kind: 'receipt', partyId: s.dealerId, businessDate: today, amount: '100.00', accountId: cash });
  const busiest = String((await sql('select account_id from radcore.journal_lines where account_id <> $1 group by 1 order by count(*) desc limit 1', [cash]))[0]!['account_id']), wrong: string[] = [];
  for (const [name, path, numbers] of [['account ledger', `ledger?accountId=${busiest}`, 3], ['party ledger', `party-ledger?partyId=${s.dealerId}`, 4], ['cash book', `cash-book?accountId=${cash}`, 1]] as const) {
    await page.setViewportSize({ width: 320, height: 800 }); await page.goto(`/accounts/reports/${path}&from=2026-04-01&to=${today}`); await expect(main(page).locator('tbody td a').first()).toBeVisible({ timeout: 30_000 });
    for (const w of [320, 360, 768, 1366]) { await page.setViewportSize({ width: w, height: 800 }); await page.waitForTimeout(250);
      const seen = await page.evaluate(() => { const all: string[] = [], bad: string[] = []; const walk = document.createTreeWalker(document.querySelector('#main')!, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) { const e = n.parentElement!; if (e.closest('td, th') === null || !e.checkVisibility()) continue; const td = e.closest('td, th')!, t = (td.textContent ?? '').trim(); if (!/^[A-Z]{1,8}[-/][\dA-Z/-]*\d$|\d{2}-\d{2}-\d{4}/.test(t)) continue;
          const g = document.createRange(); g.selectNodeContents(td); const whole = /^[A-Z]{1,8}[-/][\dA-Z/-]*\d$/.exec(t) ?? /^\d{2}-\d{2}-\d{4}$/.exec(t); if (whole === null) continue; all.push(t); if (new Set([...g.getClientRects()].filter((x) => x.width > 1).map((x) => Math.round(x.top / 8))).size > 1) bad.push(t); }
        return { numbers: all.filter((t) => /^[A-Z]/.test(t)).length, dates: all.filter((t) => /^\d/.test(t)).length, some: [...new Set(all)].slice(0, 6), bad: [...new Set(bad)], over: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
      console.log(`O907L ${browserName} ${name} ${w} => ${JSON.stringify(seen)}`); if (seen.numbers < numbers) wrong.push(`${name} ${w}: only ${seen.numbers} numbers seen`); if (seen.bad.length > 0 || seen.over > 0) wrong.push(`${name} ${w}: ${JSON.stringify(seen)}`); }
    if (browserName !== 'webkit') { await page.setViewportSize({ width: 320, height: 800 }); await page.screenshot({ path: `e2e/shots/907l-${browserName}-${name.replace(' ', '-')}.png` }); }
  }
  expect(wrong).toEqual([]);
});
