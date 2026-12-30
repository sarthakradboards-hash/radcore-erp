// Throwaway (RAD-277): which ways of starting a download each engine honours. No app, two local servers. Never merged.
import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';

const CSV = 'a,b\n1,2\n';
const files = createServer((req, res) => {
  const type = new URL(req.url!, 'http://x').searchParams.get('type') ?? 'text/csv';
  res.writeHead(200, { 'content-type': type, 'content-disposition': 'attachment; filename="x.csv"', 'access-control-allow-origin': '*' });
  res.end(CSV);
});
const site = createServer((req, res) => {
  const url = new URL(req.url!, 'http://x');
  if (url.pathname === '/file') {
    res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="x.csv"' });
    return res.end(CSV);
  }
  res.writeHead(200, { 'content-type': 'text/html', ...(url.searchParams.has('coop') ? { 'cross-origin-opener-policy': 'same-origin' } : {}) });
  res.end('<!doctype html><title>t</title><button>go</button>');
});

test('download ways', async ({ page, browserName }) => {
  test.setTimeout(120_000);
  await new Promise<void>((r) => files.listen(4555, '127.0.0.1', r));
  await new Promise<void>((r) => site.listen(4556, '127.0.0.1', r));
  const file = 'http://127.0.0.1:4555/f';
  const ways: [string, string, string][] = [
    ['no COOP, assign, other origin', '', `setTimeout(()=>location.assign('${file}'),50)`],
    ['COOP, assign, other origin', '?coop', `setTimeout(()=>location.assign('${file}'),50)`],
    ['COOP, assign, same origin', '?coop', `setTimeout(()=>location.assign('/file'),50)`],
    ['COOP, assign, octet-stream', '?coop', `setTimeout(()=>location.assign('${file}?type=application/octet-stream'),50)`],
    ['COOP, link click', '?coop', `setTimeout(()=>{const a=document.createElement('a');a.href='${file}';document.body.append(a);a.click()},50)`],
    ['COOP, link with download', '?coop', `setTimeout(()=>{const a=document.createElement('a');a.href='${file}';a.download='';document.body.append(a);a.click()},50)`],
    ['COOP, fetch then blob', '?coop', `fetch('${file}').then(r=>r.blob()).then(b=>{const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='x.csv';document.body.append(a);a.click()})`],
  ];
  const out: string[] = [];
  for (const [name, query, script] of ways) {
    await page.goto(`http://127.0.0.1:4556/${query}`);
    const download = page.waitForEvent('download', { timeout: 8000 }).then(() => 'download', () => 'NO download');
    await page.evaluate(script);
    out.push(`${browserName} | ${name} | ${await download}`);
  }
  console.log(out.join('\n'));
  expect(out).toHaveLength(ways.length);
  files.close();
  site.close();
});
