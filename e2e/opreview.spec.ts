// Test round only, never merged (RAD-277): does a picture from the files bucket show in this browser? Made-up picture, a server of this test's own at the bucket's origin.
import { createServer, type Server } from 'node:http';
import { crc32, deflateSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
const PORT = Number(process.env['E2E_S3_PORT'] ?? 8333), FILES = `http://127.0.0.1:${PORT}`, who = () => test.info().project.name;
const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4); size.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body)); return Buffer.concat([size, body, sum]); };
/** A valid 40 by 30 picture, red. */
const head = Buffer.alloc(13); head.writeUInt32BE(40, 0); head.writeUInt32BE(30, 4); head[8] = 8; head[9] = 2;
const GOOD = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: 30 }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(120, Buffer.from([200, 30, 30]))]))))), chunk('IEND', Buffer.alloc(0))]);
const SPEC = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
/** The specific picture's own checksums, right or wrong. */
const sound = (png: Buffer) => { for (let at = 8; at < png.length;) { const n = png.readUInt32BE(at); if (crc32(png.subarray(at + 4, at + 8 + n)) !== png.readUInt32BE(at + 8 + n)) return `bad checksum in ${png.subarray(at + 4, at + 8)}`; at += 12 + n; } return 'sound'; };
let server: Server; const asked: string[] = [];
test.beforeAll(async () => { server = createServer((q, r) => { asked.push(`${q.method} ${q.url}`); if (q.method !== 'GET') { q.resume(); r.writeHead(204, { 'access-control-allow-origin': '*' }).end(); return; } r.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(q.url!.includes('spec') ? SPEC : GOOD); }); await new Promise<void>((done, bad) => { server.once('error', bad); server.listen(PORT, '127.0.0.1', done); }); });
test.afterAll(async () => { await new Promise((done) => server.close(done)); });
const show = (p: Page, url: string) => p.evaluate((src) => new Promise<string>((done) => { const i = new Image(); i.onload = () => done(`shown ${i.naturalWidth}x${i.naturalHeight}`); i.onerror = () => done('not shown'); setTimeout(() => done('no answer in 8 s'), 8000); i.src = src; document.body.append(i); }), url);
test('a picture from the bucket shows', async ({ page, pageProblems }) => {
  const got: Record<string, string> = { 'the spec picture': sound(SPEC), 'my picture': sound(GOOD) };
  for (const name of ['good', 'spec']) { await page.goto('/'); got[`${name}, real server, fresh page`] = await show(page, `${FILES}/radcore-files/uploads/${name}.png`); }
  await page.goto('/'); await page.evaluate(async (f) => { await fetch(`${f}/radcore-files`, { method: 'POST', body: 'x' }); const form = Object.assign(document.createElement('form'), { method: 'post', action: `${f}/radcore-files` }); document.body.append(form); form.submit(); }, FILES); await page.waitForTimeout(800); got['good, real server, after a form was sent'] = await show(page, `${FILES}/radcore-files/uploads/good2.png`);
  await page.route(`${FILES}/**`, (r) => r.fulfill({ status: 200, contentType: 'image/png', body: r.request().url().includes('spec') ? SPEC : GOOD }));
  for (const name of ['good', 'spec']) { await page.goto('/'); got[`${name}, answered by the test, fresh page`] = await show(page, `${FILES}/radcore-files/uploads/${name}3.png`); }
  console.log(`OPREVIEW ${who()} => ${JSON.stringify(got, null, 1)} server saw ${JSON.stringify(asked)} page said ${JSON.stringify(pageProblems)}`);
  expect(got['good, real server, fresh page']).toBe('shown 40x30'); expect(got['good, real server, after a form was sent']).toBe('shown 40x30');
});
