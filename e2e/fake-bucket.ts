// The files bucket for journeys that upload (RAD-171): CI runs no SeaweedFS in the e2e job. It answers what the app
// asks of S3: the browser's presigned POST (the policy's size range and Content-Type enforced) and the file store's
// copy, head, ranged get, put and delete, path style. It checks no signature and keeps objects in memory, so it proves
// nothing about the real bucket's access rules; the S3 smoke test and the lib-platform tests cover those.
import { createServer, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';

const PORT = Number(process.env['E2E_S3_PORT'] ?? 8333);
const BUCKET = 'radcore-files';
const objects = new Map<string, { body: Buffer; type: string }>();

function send(res: ServerResponse, status: number, headers: OutgoingHttpHeaders = {}, body?: Buffer | string): void {
  res.writeHead(status, { 'access-control-allow-origin': '*', 'access-control-expose-headers': '*', ...headers });
  res.end(body);
}
const fail = (res: ServerResponse, status: number, code: string): void => send(res, status, { 'content-type': 'application/xml' },
  `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);

/** A multipart form's parts, by name. */
function parts(body: Buffer, boundary: string): Map<string, Buffer> {
  const mark = Buffer.from(`--${boundary}`);
  const found = new Map<string, Buffer>();
  for (let at = body.indexOf(mark); at !== -1;) {
    const next = body.indexOf(mark, at + mark.length);
    if (next === -1) break;
    const chunk = body.subarray(at + mark.length + 2, next - 2);
    const split = chunk.indexOf('\r\n\r\n');
    found.set(/name="([^"]*)"/.exec(chunk.subarray(0, split).toString('utf8'))?.[1] ?? '', chunk.subarray(split + 4));
    at = next;
  }
  return found;
}

/** What the upload's policy refuses: a size outside its range, or another Content-Type than it names. */
function refusedBy(policy: string, size: number, type: string): string | null {
  const { conditions = [] } = JSON.parse(Buffer.from(policy, 'base64').toString('utf8') || '{}') as { conditions?: unknown[] };
  for (const c of conditions) {
    if (Array.isArray(c) && c[0] === 'content-length-range' && (size < Number(c[1]) || size > Number(c[2]))) return 'EntityTooLarge';
    const named = Array.isArray(c) ? (c[0] === 'eq' && c[1] === '$Content-Type' ? c[2] : undefined) : (c as Record<string, unknown>)['Content-Type'];
    if (named !== undefined && named !== type) return 'AccessDenied';
  }
  return null;
}

createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const path = decodeURIComponent(url.pathname);
    if (req.method === 'OPTIONS') return send(res, 204, { 'access-control-allow-methods': '*', 'access-control-allow-headers': '*' });
    if (req.method === 'POST' && path === `/${BUCKET}`) {
      const boundary = /boundary=(.+)$/.exec(req.headers['content-type'] ?? '')?.[1];
      const form = boundary === undefined ? undefined : parts(body, boundary);
      const key = form?.get('key')?.toString('utf8');
      const file = form?.get('file');
      if (form === undefined || key === undefined || file === undefined) return fail(res, 400, 'InvalidArgument');
      const type = form.get('Content-Type')?.toString('utf8') ?? 'binary/octet-stream';
      const refused = refusedBy((form.get('Policy') ?? form.get('policy'))?.toString('utf8') ?? '', file.length, type);
      if (refused !== null) return fail(res, 403, refused);
      objects.set(key, { body: file, type });
      return send(res, 204);
    }
    if (!path.startsWith(`/${BUCKET}/`)) return fail(res, 404, 'NoSuchBucket');
    const key = path.slice(BUCKET.length + 2);
    if (req.method === 'PUT') {
      const source = req.headers['x-amz-copy-source'];
      if (typeof source !== 'string') {
        objects.set(key, { body, type: req.headers['content-type'] ?? 'binary/octet-stream' });
        return send(res, 200, { etag: '"fake"' });
      }
      const from = objects.get(decodeURIComponent(source).replace(/^\//, '').replace(`${BUCKET}/`, ''));
      if (from === undefined) return fail(res, 404, 'NoSuchKey');
      objects.set(key, { body: Buffer.from(from.body), type: from.type });
      return send(res, 200, { 'content-type': 'application/xml' },
        `<?xml version="1.0" encoding="UTF-8"?><CopyObjectResult><ETag>"fake"</ETag><LastModified>${new Date().toISOString()}</LastModified></CopyObjectResult>`);
    }
    if (req.method === 'DELETE') {
      objects.delete(key);
      return send(res, 204);
    }
    const found = objects.get(key);
    if (found === undefined) return req.method === 'HEAD' ? send(res, 404) : fail(res, 404, 'NoSuchKey');
    const disposition = url.searchParams.get('response-content-disposition');
    const headers: OutgoingHttpHeaders = { 'content-type': url.searchParams.get('response-content-type') ?? found.type, etag: '"fake"',
      'accept-ranges': 'bytes', 'last-modified': new Date().toUTCString(), ...(disposition === null ? {} : { 'content-disposition': disposition }) };
    if (req.method === 'HEAD') return send(res, 200, { ...headers, 'content-length': found.body.length });
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (range === null) return send(res, 200, { ...headers, 'content-length': found.body.length }, found.body);
    const first = Number(range[1]);
    const last = Math.min(range[2] === '' ? found.body.length - 1 : Number(range[2]), found.body.length - 1);
    const slice = found.body.subarray(first, last + 1);
    return send(res, 206, { ...headers, 'content-range': `bytes ${first}-${last}/${found.body.length}`, 'content-length': slice.length }, slice);
  });
}).listen(PORT, '127.0.0.1');
