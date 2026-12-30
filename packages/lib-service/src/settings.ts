// The workshop's settings (ADR-011 §7, §8, §11; W11, RAD-190): the texts printed on its documents, and the days its
// deadlines allow (the clock that reads them is W7's).
import { AppError, defineSetting, linkMaxDays, type SettingDef } from '@radcore/lib-platform';
import { isServiceBay } from '@radcore/lib-stock';
import { z } from 'zod';

const terms = (key: string, label: string, description: string) =>
  defineSetting(key, z.string().trim().max(2000), '', { label, description, input: { kind: 'text' } });
const days = (key: string, label: string, description: string) =>
  defineSetting(key, z.number().int().min(1).max(60), 2, { label, description, input: { kind: 'integer' } });

const COMPANY_LINE = terms('service.company_line', 'Workshop line on job documents',
  'A line printed under the company name on the job receipt and estimate, such as the service centre’s address and hours.');
const RECEIPT_TERMS = terms('service.receipt_terms', 'Job receipt terms', 'The terms printed on the job receipt the customer gets when a device is taken in.');
const QUOTE_TERMS = terms('service.quote_terms', 'Estimate terms', 'The terms printed on a repair estimate.');
export const DIAGNOSIS_DAYS = days('service.diagnosis_days', 'Days to diagnose', 'Working time from receiving a device to submitting its diagnosis.');
export const REPAIR_DAYS = days('service.repair_days', 'Days to repair', 'Working time from the customer’s approval to the repair being done; time waiting for parts is added.');

/** How long a tracking link lasts; never longer than any link may (`platform.public_link_max_days`). */
export const TRACK_LINK_DAYS = defineSetting('service.track_link_days', z.number().int().min(1).max(365), 30, {
  label: 'Tracking links last', description: 'How many days a link sent to a customer to follow their job stays open.', input: { kind: 'integer' },
  check: async (ctx, n) => {
    const most = ctx.settings.get(linkMaxDays);
    return n > most ? `At most ${most} days: no shared link lasts longer` : null;
  },
});

const PLACE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/;
const place = (key: string, label: string, description: string) =>
  defineSetting(key, z.string().regex(PLACE, 'A place id'), '', { label, description, input: { kind: 'reference', record: 'place' } });
/** Where fitted parts come from, and the bay they go to (ADR-011 §6, W6 RAD-185): stored as place ids; with either unset, no part is fitted. */
export const PARTS_PLACE = place('service.parts_place', 'The parts store', 'The place spare parts are issued from when fitted to a job.');
export const BAY = defineSetting('service.bay', z.string().regex(PLACE, 'A place id'), '', {
  label: 'The service bay', description: 'The place a fitted part waits in until it is billed. It must be of kind Service bay.', input: { kind: 'reference', record: 'service_bay' },
  check: async (ctx, id) => {
    const other = 'Choose a place of kind Service bay';
    return id === '' ? null : await isServiceBay(ctx, id).then((bay) => (bay ? null : other), (e: unknown) => {
      if (!(e instanceof AppError)) throw e;
      return e.code === 'location_inactive' ? 'That place is switched off: choose another' : other;
    });
  },
});

export const COUNTER_FORM_HOURS = defineSetting('service.counter_form_hours', z.number().int().min(1).max(24), 24,
  { label: 'Hours a counter form waits', description: 'A form the customer filled in at the QR poster that isn’t received within this many hours is deleted. At most 24: the file store’s incoming/ area drops a day-old file.',
    input: { kind: 'integer' } });


/** This library's settings, for apps/api's catalogue (ADR-001 §8c). */
export const settings: readonly SettingDef<unknown>[] = [COMPANY_LINE, RECEIPT_TERMS, QUOTE_TERMS, DIAGNOSIS_DAYS, REPAIR_DAYS, COUNTER_FORM_HOURS, TRACK_LINK_DAYS, PARTS_PLACE, BAY];
