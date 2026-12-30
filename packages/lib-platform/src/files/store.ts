// The file store (ADR-004 §2, RAD-43): S3 (SeaweedFS in development and CI) through presigned links, so neither the
// API nor the database holds a whole file (RC-191). The endpoint comes only from settings (ADR-003 §7).
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import {
  CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, type GetObjectCommandInput, HeadObjectCommand, NotFound, PutObjectCommand, S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Config } from '../config.ts';
import type { Logger } from '../log.ts';
import { FILE_KINDS, SERVER_FILE_KINDS, type FileKind, type ServerFileKind } from './kinds.ts';
import { confirmsType, MAGIC_BYTES } from './magic.ts';

const DOWNLOAD_SECONDS = 60;
const UPLOAD_SECONDS = 5 * 60;
// A browser's upload lands at `incoming/<kind>/<uuid>`, the only key its POST policy names; the check copies it to
// `<kind>/<uuid>`, which no policy names, and checks and serves only that copy (auditor-2 on #112).
const INCOMING = 'incoming/';

export type FileStore = {
  /** A short-lived link that downloads the file as an attachment named `filename`, never cached. */
  downloadUrl(key: string, filename: string): Promise<string>;
  /** A view kind's link (item pictures, RAD-89): the same GET, inline as its checked type. Only files.viewLinks uses it. */
  viewUrl(key: string, contentType: string): Promise<string>;
  /** Copies `incoming/<key>` to `key`, checks the copy (exists, size, type, magic bytes), then removes the upload.
   * A refused copy stays, never served: the instance role deletes only under incoming/ (ADR-004 §2). */
  verifyUpload(key: string, kind: FileKind, staged?: boolean): Promise<{ size: number; contentType: string }>;
  /** A counter form's checked copy, `incoming/form/<key>`, copied to `to` (`<kind>/<file row id>`) when the device is received, and the staged one removed. */
  releaseStaged(key: string, to: string): Promise<void>;
  /** A discarded or expired form's file: its upload and its staged copy, both under incoming/, where the app may delete (ADR-004 §2). */
  deleteStaged(key: string): Promise<void>;
  /** A 5-minute presigned POST that writes only `incoming/<key>`; the bucket refuses a bigger file, another type,
   * another key or any extra field (ADR-004 §2). */
  presignUpload(kind: FileKind, contentType: string): Promise<{ key: string; url: string; fields: Record<string, string> }>;
  /** The server's own upload (an export, RAD-47), after its transaction commits: one streamed PutObject, so no process
   * holds the whole file (ADR-004 §2). */
  putFile(kind: ServerFileKind, path: string, contentType: string): Promise<{ key: string; size: number }>;
  /** A checked file's bytes, for a worker job (a bank statement, RAD-159); never in the api (RC-191). */
  readFile(key: string, kind: FileKind): Promise<Uint8Array>;
};

/** An uploaded file that doesn't fit its kind. The message names the rule, never the file's name or content. */
export class UploadRefused extends Error {
  constructor(reason: string) {
    super(`upload refused: ${reason}`);
    this.name = 'UploadRefused';
  }
}

type Credentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string; expiration?: Date };
/** The SDK's own credential chain, which may fetch (the instance role's comes from IMDS); `forceRefresh` fetches anew. */
export type CredentialSource = (options?: { forceRefresh?: boolean }) => Promise<Credentials>;

/** The instance role's credentials last about six hours. */
const REFRESH_AHEAD_MS = 15 * 60_000;
const RETRY_MS = 60_000;

/**
 * Credentials fetched before anything signs, and refreshed in the background (auditor-2, ADR-001 §8): left to the SDK,
 * a presign inside a transaction could make a network call. Here signing only reads what's held.
 */
export async function heldCredentials(source: CredentialSource, log: Logger): Promise<{ read: () => Promise<Credentials>; stop(): void }> {
  let current = await source();
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const schedule = (ms: number) => {
    if (stopped) return;
    timer = setTimeout(() => void refresh(), ms);
    timer.unref();
  };
  const untilRefresh = () => current.expiration === undefined ? null
    : Math.max(current.expiration.getTime() - Date.now() - REFRESH_AHEAD_MS, RETRY_MS);
  const refresh = async () => {
    try {
      current = await source({ forceRefresh: true });
      const next = untilRefresh();
      if (next !== null) schedule(next);
    } catch (err) {
      log.error('file store: refreshing the S3 credentials failed; trying again in a minute', err);
      schedule(RETRY_MS);
    }
  };
  const first = untilRefresh();
  if (first !== null) schedule(first);
  return { read: async () => current, stop: () => { stopped = true; clearTimeout(timer); } };
}

/** The process's file store: keys from settings in development and CI, else the instance role's held credentials. */
export async function startFileStore(s3: Config['s3'], log: Logger): Promise<{ store: FileStore; name: string; stop(): Promise<void> }> {
  if (s3.accessKeyId !== null && s3.secretAccessKey !== null) {
    return { store: createFileStore(s3), name: 'file store', stop: async () => undefined };
  }
  // A client with no keys gives the SDK's default chain: the instance role in staging and production.
  const held = await heldCredentials(new S3Client({ region: s3.region }).config.credentials, log);
  return { store: createFileStore(s3, s3Client(s3, held.read)), name: 'file store', stop: async () => held.stop() };
}

function s3Client(s3: Config['s3'], held?: () => Promise<Credentials>): S3Client {
  return new S3Client({
    region: s3.region,
    ...(s3.endpoint !== null ? { endpoint: s3.endpoint, forcePathStyle: true } : {}),
    ...(s3.accessKeyId !== null && s3.secretAccessKey !== null
      ? { credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey } }
      : held === undefined ? {} : { credentials: held }),
    // A checksum is signed only where S3 requires one, so a presigned link's body isn't held to the empty body's.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

/** `Content-Disposition: attachment` with an ASCII fallback name and the exact name UTF-8 encoded (RFC 6266). */
export function attachment(filename: string): string {
  const base = filename.split(/[/\\]/).at(-1) ?? '';
  const ascii = base.replace(/[^\x20-\x7e]|["\\]/g, '_').trim() || 'file';
  // RFC 5987's attr-chars exclude ' ( ) *, which encodeURIComponent leaves as they are; ' ends the charset part.
  const exact = encodeURIComponent(base || 'file').replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${exact}`;
}

export function createFileStore(s3: Config['s3'], client: S3Client = s3Client(s3)): FileStore {
  const Bucket = s3.bucket;
  const link = (key: string, response: Partial<GetObjectCommandInput>) => getSignedUrl(client,
    new GetObjectCommand({ Bucket, Key: key, ...response, ResponseCacheControl: 'private, no-store' }),
    { expiresIn: DOWNLOAD_SECONDS });
  const mustAllow = (kind: FileKind, contentType: string) => {
    if (!(FILE_KINDS[kind].types as readonly string[]).includes(contentType)) {
      throw new UploadRefused(`a ${kind} can't be ${JSON.stringify(contentType)}`);
    }
  };
  return {
    // The generic type: WebKit in our tests shows a text/csv attachment as a page. The name keeps the file's ending.
    downloadUrl: (key, filename) => link(key, { ResponseContentDisposition: attachment(filename), ResponseContentType: 'application/octet-stream' }),
    viewUrl: (key, contentType) => link(key, { ResponseContentDisposition: 'inline', ResponseContentType: contentType }),

    async verifyUpload(key, kind, staged = false) {
      // Keys are made by the server as `<kind>/<uuid>`, so a key can't be passed off as another kind's.
      if (!key.startsWith(`${kind}/`)) throw new UploadRefused(`the key isn't a ${kind} key`);
      const rule = FILE_KINDS[kind];
      // The browser may POST again until its policy expires, so what's checked and served is a copy made once: a
      // retried job checks the copy already made and never copies newer bytes over it (auditor). Only this job
      // writes `key`, so nothing races between the HEAD and the copy.
      // A counter form's file is kept under incoming/form/ until the device is received, so a discarded form's can be deleted (ADR-011 §7).
      const at = staged ? `${INCOMING}form/${key}` : key;
      const copied = await client.send(new HeadObjectCommand({ Bucket, Key: at })).then(() => true, (err: unknown) => {
        if (err instanceof NotFound) return false;
        throw err;
      });
      if (!copied) {
        await client.send(new CopyObjectCommand({ Bucket, Key: at, CopySource: `${Bucket}/${INCOMING}${key}` }))
          .catch((err: unknown) => {
            // Nothing was uploaded: the check below says so.
            if (!(err instanceof S3ServiceException && err.$metadata.httpStatusCode === 404)) throw err;
          });
      }
      try {
        const meta = await client.send(new HeadObjectCommand({ Bucket, Key: at })).catch((err: unknown) => {
          if (err instanceof NotFound) throw new UploadRefused('nothing was uploaded');
          throw err;
        });
        const size = meta.ContentLength ?? 0;
        if (size === 0) throw new UploadRefused('the file is empty');
        if (size > rule.maxBytes) throw new UploadRefused(`the file is larger than ${rule.maxBytes} bytes`);
        const contentType = meta.ContentType ?? '';
        mustAllow(kind, contentType);
        const first = await client.send(new GetObjectCommand({ Bucket, Key: at, Range: `bytes=0-${MAGIC_BYTES - 1}` }));
        const head = await first.Body?.transformToByteArray() ?? new Uint8Array();
        if (!confirmsType(contentType, head)) throw new UploadRefused(`the file doesn't begin the way a ${contentType} must`);
        return { size, contentType };
      } finally {
        // The upload has served its turn either way; a retry works from the copy.
        await client.send(new DeleteObjectCommand({ Bucket, Key: `${INCOMING}${key}` }));
      }
    },

    async releaseStaged(key, to) {
      // A retry after the staged copy was removed: it was released already.
      const gone = await client.send(new CopyObjectCommand({ Bucket, Key: to, CopySource: `${Bucket}/${INCOMING}form/${key}` })).then(() => false,
        (err: unknown) => {
          if (err instanceof S3ServiceException && err.$metadata.httpStatusCode === 404) return true;
          throw err;
        });
      if (!gone) await client.send(new DeleteObjectCommand({ Bucket, Key: `${INCOMING}form/${key}` }));
    },

    async deleteStaged(key) {
      for (const k of [`${INCOMING}${key}`, `${INCOMING}form/${key}`]) await client.send(new DeleteObjectCommand({ Bucket, Key: k }));
    },

    async presignUpload(kind, contentType) {
      mustAllow(kind, contentType);
      const key = `${kind}/${randomUUID()}`;
      // The policy fixes bucket, key under incoming/, type, size range and expiry; S3 refuses any field it doesn't
      // name, so the browser can't add an ACL, nor ever write `key` itself.
      const { url, fields } = await createPresignedPost(client, { Bucket, Key: `${INCOMING}${key}`, Expires: UPLOAD_SECONDS,
        Fields: { 'Content-Type': contentType }, Conditions: [['content-length-range', 1, FILE_KINDS[kind].maxBytes]] });
      return { key, url, fields };
    },

    async putFile(kind, path, contentType) {
      // A caller's mistake, not a person's: the server chose the type.
      if (!(SERVER_FILE_KINDS[kind].types as readonly string[]).includes(contentType)) {
        throw new TypeError(`a ${kind} file can't be ${JSON.stringify(contentType)}`);
      }
      const { size } = await stat(path);
      const key = `${kind}/${randomUUID()}`;
      await client.send(new PutObjectCommand({ Bucket, Key: key, Body: createReadStream(path), ContentLength: size,
        ContentType: contentType }));
      return { key, size };
    },

    async readFile(key, kind) {
      // Only a checked copy's key, `<kind>/<uuid>`: never an upload still under incoming/.
      if (!key.startsWith(`${kind}/`)) throw new TypeError(`the key isn't a ${kind} key`);
      const got = await client.send(new GetObjectCommand({ Bucket, Key: key }));
      if ((got.ContentLength ?? 0) > FILE_KINDS[kind].maxBytes) throw new UploadRefused(`the file is larger than ${FILE_KINDS[kind].maxBytes} bytes`);
      return await got.Body?.transformToByteArray() ?? new Uint8Array();
    },
  };
}
