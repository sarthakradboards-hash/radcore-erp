// Writing a setting (M1-30, RAD-92): only lib-platform may write the settings table (D7). One row per setting, so two
// people changing two settings at once never overwrite each other.
import { platformTx, settings } from '@radcore/db/platform';
import { eq } from 'drizzle-orm';
import type { Ctx } from './ctx.ts';
import { settingRow, type StoredSetting } from './settings.ts';

/** Stores a module's setting, checked first; `null` brings back its default. A `platform.*` setting is refused: a
 * module's service mustn't change lib-platform's own, such as linkMaxDays (auditor-2 on #181). */
export async function saveSetting<T>(ctx: Ctx, def: StoredSetting<T>, value: T | null): Promise<void> {
  if (def.key.startsWith('platform.')) throw new TypeError(`${def.key} is lib-platform's: a module can't change it`);
  await storeSetting(ctx, def.key, value === null ? null : settingRow(def, value).value);
}

/** Writes a value already checked, or removes the row for null: for saveSetting and PUT /settings/:key (RAD-132). */
export async function storeSetting(ctx: Ctx, key: string, value: unknown): Promise<void> {
  const tx = platformTx(ctx);
  if (value === null) {
    await tx.delete(settings).where(eq(settings.key, key));
    return;
  }
  await tx.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}
