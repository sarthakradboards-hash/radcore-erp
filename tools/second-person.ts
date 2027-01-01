// A second person checks an arrival (D-029): whoever recorded or last changed a receipt can't post it.
import { randomUUID } from 'node:crypto';
import type { Ctx } from '@radcore/lib-platform';

export const checker = (ctx: Ctx): Ctx => (ctx.principal.kind === 'user' ? { ...ctx, principal: { ...ctx.principal, userId: randomUUID() } } : ctx);
