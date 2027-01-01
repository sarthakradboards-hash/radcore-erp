// Renames an item inside the caller's transaction, for tests of the names documents keep (D-066).
import type { Ctx } from '@radcore/lib-platform';
import { sql } from 'drizzle-orm';
import { rawOf } from '../packages/db/src/tx.ts';

export const renameItem = async (ctx: Ctx, id: string, name = 'Renamed'): Promise<void> => {
  await rawOf(ctx.tx).execute(sql`update radcore.items set name = ${name} where id = ${id}`);
};
