import { expect, it } from 'vitest';
import { ApiError } from '../../../../lib/api-client.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { photoMessage, photoType } from './photo-errors.ts';

const err = (code: string) => new ApiError(409, { code, message: 'x', requestId: '' } as never);

it('words each declared refusal on its own, and anything else as try again', () => {
  expect(photoMessage(err('too_many_files'))).toBe(t('service.public.photos.err.full'));
  expect(photoMessage(err('wrong_status'))).toBe(t('service.public.photos.err.closed'));
  expect(photoMessage(err('server_error'))).toBe(t('service.public.photos.failed'));
  expect(photoMessage(new Error('network'))).toBe(t('service.public.photos.failed'));
});

it('takes a file’s type from its extension when the browser gives none', () => {
  expect(photoType({ name: 'IMG_1.HEIC', type: '' })).toBe('image/heic');
  expect(photoType({ name: 'a.jpg', type: 'image/jpeg' })).toBe('image/jpeg');
  expect(photoType({ name: 'a.gif', type: '' })).toBe('');
});
