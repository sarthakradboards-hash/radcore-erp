// Smoke test for the dev object store (SeaweedFS in compose.dev.yml): a presigned PUT, then a presigned GET.
// It needs the running store, so it runs where S3_ENDPOINT is set: CI's compose job, which has the store, or locally
// after `npm run db:up`. In CI it fails instead of skipping (RC-019); the test job, which has no store, excludes it.
import {
  CreateBucketCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachment, createFileStore } from '@radcore/lib-platform';
import { describe, expect, it } from 'vitest';

const env = process.env;

// Staging's smoke job runs this file against real S3 (S3_REAL_POLICY=1), where there's no dev store to find.
const REAL_S3 = env['S3_REAL_POLICY'] === '1';
// A presigned POST of a PDF-shaped body of `size` bytes, with these form fields; the store's answer.
const post = async (url: string, fields: Record<string, string>, size: number) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  form.append('file', new Blob([Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(Math.max(0, size - 9))])]));
  return (await fetch(url, { method: 'POST', body: form })).status;
};

it.runIf(env['CI'] && !env['S3_ENDPOINT'] && !REAL_S3)('has its object store in CI', () => {
  expect.fail('S3_ENDPOINT is not set: in CI this smoke test must run, not skip');
});

const client = () => new S3Client({
  endpoint: env['S3_ENDPOINT'] ?? '',
  region: env['S3_REGION'] ?? '',
  forcePathStyle: true,
  // Otherwise the SDK signs a checksum of the empty body into a presigned PUT, and the real body fails it.
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
  credentials: { accessKeyId: env['S3_ACCESS_KEY_ID'] ?? '', secretAccessKey: env['S3_SECRET_ACCESS_KEY'] ?? '' },
});

describe.skipIf(!env['S3_ENDPOINT'])('dev object store', () => {
  it('accepts a presigned PUT and serves it back on a presigned GET', async () => {
    const s3 = client();
    const Bucket = `smoke-${randomUUID()}`;
    const Key = 'hello.txt';
    await s3.send(new CreateBucketCommand({ Bucket }));

    const put = await fetch(await getSignedUrl(s3, new PutObjectCommand({ Bucket, Key }), { expiresIn: 60 }),
      { method: 'PUT', body: 'radcore' });
    expect(put.status, await put.clone().text()).toBe(200);

    const get = await fetch(await getSignedUrl(s3, new GetObjectCommand({ Bucket, Key }), { expiresIn: 60 }));
    expect(get.status).toBe(200);
    expect(await get.text()).toBe('radcore');

    // Unsigned access is refused, so the store isn't open to anything on the machine.
    expect((await fetch(`${env['S3_ENDPOINT']}/${Bucket}/${Key}`)).status).toBe(403);
  });
});

// RAD-43 (RC-096, RC-191): lib-platform's file store against the dev store. Each test uploads straight to the bucket,
// as a browser's presigned POST would, then checks what the API does with the result.
describe.skipIf(!env['S3_ENDPOINT'])('file store', () => {
  const store = async () => {
    const s3 = client();
    const bucket = `files-${randomUUID()}`;
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    // An upload as the browser's POST leaves it: under incoming/, where the check copies it from.
    const put = (Key: string, body: Buffer | string, ContentType: string) =>
      s3.send(new PutObjectCommand({ Bucket: bucket, Key: `incoming/${Key}`, Body: body, ContentType }));
    const files = createFileStore({ region: env['S3_REGION'] ?? '', bucket, endpoint: env['S3_ENDPOINT'] ?? '',
      accessKeyId: env['S3_ACCESS_KEY_ID'] ?? '', secretAccessKey: env['S3_SECRET_ACCESS_KEY'] ?? '' }, s3);
    // Whether an object is there.
    const exists = (Key: string) => s3.send(new HeadObjectCommand({ Bucket: bucket, Key })).then(() => true, () => false);
    const typeOf = async (Key: string) => (await s3.send(new HeadObjectCommand({ Bucket: bucket, Key }))).ContentType;
    return { put, files, exists, typeOf };
  };

  it('accepts an upload that fits its kind, and serves it as a never-cached attachment', async () => {
    const { put, files } = await store();
    const key = `resume/${randomUUID()}`;
    await put(key, '%PDF-1.7 resume', 'application/pdf');
    expect(await files.verifyUpload(key, 'resume')).toEqual({ size: 15, contentType: 'application/pdf' });

    const get = await fetch(await files.downloadUrl(key, 'Asha CV.pdf'));
    expect(get.status).toBe(200);
    expect(get.headers.get('content-disposition')).toBe(attachment('Asha CV.pdf'));
    expect(get.headers.get('cache-control')).toBe('private, no-store');
    expect(await get.text()).toBe('%PDF-1.7 resume');
  });

  it('refuses an upload over its kind\'s size, of a type its kind doesn\'t take, empty, or missing', async () => {
    const { put, files } = await store();
    const [big, text, empty, none] = [1, 2, 3, 4].map(() => `resume/${randomUUID()}`) as [string, string, string, string];
    await put(big, Buffer.alloc(5 * 1024 * 1024 + 1), 'application/pdf');
    await put(text, 'hello', 'text/plain');
    await put(empty, '', 'application/pdf');
    await expect(files.verifyUpload(big, 'resume')).rejects.toThrow('upload refused: the file is larger than 5242880 bytes');
    await expect(files.verifyUpload(text, 'resume')).rejects.toThrow('upload refused: a resume can\'t be "text/plain"');
    await expect(files.verifyUpload(empty, 'resume')).rejects.toThrow('upload refused: the file is empty');
    await expect(files.verifyUpload(none, 'resume')).rejects.toThrow('upload refused: nothing was uploaded');
  });

  it('checks a copy and removes the upload, refused or not; a retry checks the copy again (auditor-2 on #112)', async () => {
    const { put, files, exists } = await store();
    const [ok, refused] = [`resume/${randomUUID()}`, `resume/${randomUUID()}`];
    await put(ok, '%PDF-1.7 resume', 'application/pdf');
    await put(refused, 'hello', 'text/plain');
    await files.verifyUpload(ok, 'resume');
    await expect(files.verifyUpload(refused, 'resume')).rejects.toThrow('upload refused');
    expect(await Promise.all([ok, `incoming/${ok}`, refused, `incoming/${refused}`].map(exists))).toEqual([true, false, true, false]);
    // The job's retry, after the upload was removed: the copy is checked again.
    expect(await files.verifyUpload(ok, 'resume')).toEqual({ size: 15, contentType: 'application/pdf' });
  });

  it('serves the bytes it checked, even when the browser posts other bytes afterwards and the job runs again', async () => {
    const { files } = await store();
    const upload = await files.presignUpload('resume', 'application/pdf');
    expect(await post(upload.url, upload.fields, 1024)).toBe(204);
    await files.verifyUpload(upload.key, 'resume');
    // Within the policy's five minutes, the same fields again: a bigger body that begins the same way.
    expect(await post(upload.url, upload.fields, 2048)).toBe(204);
    // The job retried after it recorded the file ready: it checks its copy, and copies nothing new over it (auditor).
    expect(await files.verifyUpload(upload.key, 'resume')).toEqual({ size: 1024, contentType: 'application/pdf' });
    const get = await fetch(await files.downloadUrl(upload.key, 'cv.pdf'));
    expect((await get.arrayBuffer()).byteLength).toBe(1024);
  });

  it('refuses a file whose first bytes don\'t match its declared type', async () => {
    const { put, files } = await store();
    const key = `photo/${randomUUID()}`;
    await put(key, '<html>not a picture</html>', 'image/png');
    await expect(files.verifyUpload(key, 'photo')).rejects.toThrow('upload refused: the file doesn\'t begin the way a image/png must');
  });

  it('reads a checked file back for a worker job, only by its own kind\'s key (RAD-159)', async () => {
    const { put, files } = await store();
    const key = `statement/${randomUUID()}`;
    await put(key, 'Date,Narration\n', 'text/csv');
    await files.verifyUpload(key, 'statement');
    expect(new TextDecoder().decode(await files.readFile(key, 'statement'))).toBe('Date,Narration\n');
    await expect(files.readFile(`incoming/${key}`, 'statement')).rejects.toThrow(TypeError);
  });

  it('streams a server-written file to a key it makes, and serves it back (RAD-47\'s export)', async () => {
    const { files, typeOf } = await store();
    const dir = mkdtempSync(join(tmpdir(), 'radcore-put-'));
    const csv = 'number,total\nINV-1,1250.50\n';
    try {
      const path = join(dir, 'invoices.csv');
      writeFileSync(path, csv);
      const { key, size } = await files.putFile('export', path, 'text/csv');
      expect(key).toMatch(/^export\/[0-9a-f-]{36}$/);
      expect(size).toBe(Buffer.byteLength(csv));
      const get = await fetch(await files.downloadUrl(key, 'invoices.csv'));
      // Stored as what it is; the download link sends it as a file to save.
      expect(await typeOf(key)).toBe('text/csv');
      expect(get.headers.get('content-type')).toBe('application/octet-stream');
      expect(await get.text()).toBe(csv);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // RAD-181 (ADR-011 §7): a counter form's file is checked into incoming/form/, released to its own key when the device is
  // received, and deleted from incoming/ when the form is discarded (auditor-2 on #629).
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');

  it('checks a form\'s file into incoming/form/, releases it to its own key, and a retry of the release is harmless', async () => {
    const { put, files, exists } = await store();
    const key = `photo/${randomUUID()}`;
    const to = `photo/${randomUUID()}`;
    await put(key, PNG, 'image/png');
    expect(await files.verifyUpload(key, 'photo', true)).toEqual({ size: PNG.length, contentType: 'image/png' });
    // Kept apart from the checked files, and the upload is gone.
    expect(await Promise.all([`incoming/form/${key}`, key, `incoming/${key}`].map(exists))).toEqual([true, false, false]);
    await files.releaseStaged(key, to);
    expect(await Promise.all([to, `incoming/form/${key}`].map(exists))).toEqual([true, false]);
    // The job ran again after the staged copy was removed: nothing to copy, nothing thrown, the released file stays.
    await files.releaseStaged(key, to);
    expect(await exists(to)).toBe(true);
    expect(new Uint8Array(await (await fetch(await files.downloadUrl(to, 'device.png'))).arrayBuffer())).toEqual(new Uint8Array(PNG));
  });

  it('refuses a staged file of the wrong type as it refuses any, and deleteStaged removes the upload and the staged copy', async () => {
    const { put, files, exists } = await store();
    const [bad, kept] = [`photo/${randomUUID()}`, `photo/${randomUUID()}`];
    await put(bad, 'hello', 'text/plain');
    await expect(files.verifyUpload(bad, 'photo', true)).rejects.toThrow('upload refused');
    await put(kept, PNG, 'image/png');
    await files.verifyUpload(kept, 'photo', true);
    await put(kept, PNG, 'image/png'); // a second upload of the same key, before the form went
    await files.deleteStaged(kept);
    expect(await Promise.all([`incoming/${kept}`, `incoming/form/${kept}`, kept].map(exists))).toEqual([false, false, false]);
    // Deleting what is not there is harmless (a retried job).
    await files.deleteStaged(kept);
  });

  // ADR-004 §1's smoke test: the presigned POST's conditions are enforced by the store, not only by our code.

  it('takes a presigned POST within its policy, and the store refuses one too big, of another type or key', async () => {
    const { files } = await store();
    const upload = await files.presignUpload('resume', 'application/pdf');
    const send = (fields: Record<string, string>, size: number) => post(upload.url, fields, size);
    expect({
      within: await send(upload.fields, 1024),
      tooBig: await send(upload.fields, 5 * 1024 * 1024 + 1),
      otherType: await send({ ...upload.fields, 'Content-Type': 'text/html' }, 1024),
      otherKey: await send({ ...upload.fields, key: `resume/${randomUUID()}` }, 1024),
    }).toEqual({ within: 204, tooBig: 400, otherType: 403, otherKey: 403 });
    expect(await files.verifyUpload(upload.key, 'resume')).toEqual({ size: 1024, contentType: 'application/pdf' });
  });

});

// The one policy case SeaweedFS doesn't enforce: it accepts a form field the policy doesn't name (204 in CI), where
// real S3 answers 403. So this runs only with S3_REAL_POLICY=1, which the staging smoke job sets (M8-09), against the
// real bucket with the instance role; RAD-43's upload criterion is met when it's green there. Our code never sends
// such a field; the policy is the bucket's guard against a browser that does. A refused POST stores nothing.
describe.runIf(REAL_S3)('file store on real S3', () => {
  it('takes a POST within its policy, and refuses one with a field the policy doesn\'t name, such as an ACL', async () => {
    const s3 = { region: env['S3_REGION'] ?? '', bucket: env['S3_BUCKET_FILES'] ?? '', endpoint: null, accessKeyId: null,
      secretAccessKey: null };
    const files = createFileStore(s3);
    const upload = await files.presignUpload('resume', 'application/pdf');
    try {
      // The clean POST first, so a 403 below can't come from a missing role permission or the wrong bucket (auditor-2).
      expect(await post(upload.url, upload.fields, 1024)).toBe(204);
      // The check with the instance role: its first HEAD finds no copy yet, which only answers 404 (not 403) when the
      // role may list the bucket (ADR-004 §2), and the check depends on that (auditor on #123).
      expect(await files.verifyUpload(upload.key, 'resume')).toEqual({ size: 1024, contentType: 'application/pdf' });
      const again = await files.presignUpload('resume', 'application/pdf');
      expect(await post(again.url, { ...again.fields, acl: 'public-read' }, 1024)).toBe(403);
    } finally {
      // The upload, if the check didn't get to remove it; the refused POST stored nothing. The checked copy stays, as
      // every checked file does: the instance role deletes only under incoming/ (ADR-004 §2).
      await new S3Client({ region: s3.region }).send(new DeleteObjectCommand({ Bucket: s3.bucket, Key: `incoming/${upload.key}` }));
    }
  });
});