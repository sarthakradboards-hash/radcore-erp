// What the customer is told when a picture can't be added: each refusal the route declares has its own words, since trying again can't fix it.
import { ApiError } from '../../../../lib/api-client.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';

const BY_CODE: Partial<Record<string, MessageKey>> = { too_many_files: 'service.public.photos.err.full', wrong_status: 'service.public.photos.err.closed' };

/** The words for a failed add: the refusal's own, else the general try-again. */
export const photoMessage = (e: unknown): string => t(BY_CODE[e instanceof ApiError ? e.envelope.code : ''] ?? 'service.public.photos.failed');

const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic' };
/** The file's type; many browsers leave a HEIC file's empty, so its extension says. */
export const photoType = (f: { name: string; type: string }): string => f.type !== '' ? f.type : (TYPES[f.name.split('.').pop()?.toLowerCase() ?? ''] ?? '');
