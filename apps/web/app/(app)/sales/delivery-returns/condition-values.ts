// What the forms hold of each returned unit's state (D-059), and how it goes to the contract.
import { UNIT_CONDITIONS } from '@radcore/lib-common';
import { z } from 'zod';
import { t } from '../../../../lib/i18n/index.ts';

export const saidShape = z.array(z.object({ serialNo: z.string(), condition: z.string() }));
export type Said = z.input<typeof saidShape>[number];

/** One for each ticked serial, keeping what was already chosen. */
export const saidOf = (serials: readonly string[], before: readonly { serialNo: string; condition: string }[] = []): Said[] =>
  serials.map((serialNo) => ({ serialNo, condition: before.find((c) => c.serialNo === serialNo)?.condition ?? '' }));

/** As the contract takes them; a unit with none chosen is said on its own box, under `path`. */
export const conditionsOf = (said: readonly Said[], ctx: z.RefinementCtx, path: (string | number)[]) => said.flatMap((c, i) => {
  const condition = UNIT_CONDITIONS.find((u) => u === c.condition);
  if (condition === undefined) ctx.addIssue({ code: 'custom', message: t('sales.return.condition.choose'), path: [...path, i, 'condition'] });
  return condition === undefined ? [] : [{ serialNo: c.serialNo, condition }];
});
