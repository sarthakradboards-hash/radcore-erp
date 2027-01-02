// The kinds of file people upload, each with its size limit and allowed types (ADR-004 §2, RAD-43). The limits go
// into the presigned POST's policy, so the bucket itself refuses a bigger file, and verifyUpload checks them again.
const MB = 1024 * 1024;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const FILE_KINDS = {
  photo: { maxBytes: 10 * MB, types: ['image/jpeg', 'image/png', 'image/webp', 'image/heic'] },
  resume: { maxBytes: 5 * MB, types: ['application/pdf'] },
  statement: { maxBytes: 15 * MB, types: ['application/pdf', 'text/csv', XLSX] },
  import: { maxBytes: 25 * MB, types: ['text/csv', XLSX] },
  // Item pictures (RAD-89, ADR-004 §2): the one view kind, shown inline in the app rather than downloaded, so a link
  // writes no download event. JPEG, PNG and WebP only: browsers can't show HEIC in a page. Uploaded and seen with the
  // items keys, not file keys of their own.
  item_picture: { maxBytes: 5 * MB, types: ['image/jpeg', 'image/png', 'image/webp'], view: true,
    perms: { read: 'items:read', write: 'items:write' } },
  // A delivered booking's checklist (RAD-117, RC-208; the architect): its photo and its signed note, kept with the
  // bookings keys, since the checklist is the booking's. Downloaded, not viewed: HEIC can't show in a page.
  delivery_photo: { maxBytes: 10 * MB, types: ['image/jpeg', 'image/png', 'image/webp', 'image/heic'],
    perms: { read: 'bookings:read', write: 'bookings:write' } },
  delivery_note: { maxBytes: 10 * MB, types: ['application/pdf', 'image/jpeg', 'image/png'],
    perms: { read: 'bookings:read', write: 'bookings:write' } },
  // A supplier's bill as it came (RAD-138, ADR-008 §7, RC-172): a purchase bill posts only with it, so every posted bill
  // can be shown. Kept with the bills keys: entered under bills:write, seen by whoever reads purchasing.
  purchase_bill: { maxBytes: 10 * MB, types: ['application/pdf', 'image/jpeg', 'image/png'],
    perms: { read: 'purchasing:read', write: 'bills:write' }, prices: true },
  // An expense's bill as it came (RAD-152, ADR-009 §3): an expense posts only with it. Kept with the expenses keys.
  expense_bill: { maxBytes: 10 * MB, types: ['application/pdf', 'image/jpeg', 'image/png'],
    perms: { read: 'expenses:read', write: 'expenses:write' } },
  // A job card's photos and its intake signatures (RAD-180, ADR-011 §11): kept with the jobs keys. A signature is the
  // PNG the signing pad draws.
  job_photo: { maxBytes: 10 * MB, types: ['image/jpeg', 'image/png', 'image/webp', 'image/heic'],
    perms: { read: 'jobs:read', write: 'jobs:intake' } },
  job_signature: { maxBytes: 1 * MB, types: ['image/png'], perms: { read: 'jobs:read', write: 'jobs:intake' } },
  // A supplier's credit note as it came (RAD-191, ADR-011 §10): the supplier's credit posts only with it. Kept with the warranty
  // claims key, since a claim is where it's booked; seen by whoever reads purchasing.
  supplier_credit: { maxBytes: 10 * MB, types: ['application/pdf', 'image/jpeg', 'image/png'],
    perms: { read: 'purchasing:read', write: 'warranty_claims:write' }, prices: true },
} as const satisfies Record<string, { maxBytes: number; types: readonly string[]; view?: true;
  perms?: { read: string; write: string }; prices?: true }>;

export type FileKind = keyof typeof FILE_KINDS;

type Key = `${string}:${string}`;
/** The keys that upload and see a kind: its own (`photo_files:write`), or the ones it names. */
export const fileKeys = (kind: FileKind): { read: Key; write: Key } => {
  const rule = FILE_KINDS[kind] as { perms?: { read: Key; write: Key } };
  return rule.perms ?? { read: `${kind}_files:read`, write: `${kind}_files:write` };
};
/** Whether a kind prints purchase prices, so downloading it needs `cost:read` too (ADR-008 §13, D-113). */
export const showsPrices = (kind: FileKind): boolean => (FILE_KINDS[kind] as { prices?: true }).prices === true;
/** Whether a kind is viewed inline (item pictures) rather than downloaded with a recorded event. */
export const isViewKind = (kind: FileKind): boolean => (FILE_KINDS[kind] as { view?: true }).view === true;

/** Files the server writes itself, never uploaded by a browser: no presigned policy, so no size limit of their own;
 * the export's row cap and its size-limited volume bound them (RAD-47). */
export const SERVER_FILE_KINDS = {
  export: { types: ['text/csv', XLSX] },
} as const satisfies Record<string, { types: readonly string[] }>;

export type ServerFileKind = keyof typeof SERVER_FILE_KINDS;
