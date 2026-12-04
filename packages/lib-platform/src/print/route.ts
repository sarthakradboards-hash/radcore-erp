// A printout's route (RAD-120): `before` reads the document in a short read of its own, then renders it on the print
// pool holding no transaction (ADR-001 §8); the handler sends application/pdf and logs the looks.
import type { Look } from '@radcore/lib-common';
import type { printContract } from '../contract/print.ts';
import { defineRoute, type Route } from '../route.ts';
import type { PrintDef } from './blocks.ts';
import { renderPdf } from './pool.ts';

export function definePrintRoute<M>(contract: ReturnType<typeof printContract<string>>, def: PrintDef<M>): Route {
  return defineRoute(contract, async (_ctx, _input, { before }: { before: { pdf: Uint8Array; looks: readonly Look[] } }) =>
    ({ pdf: before.pdf, looks: [...before.looks] }), {
    before: async ({ id, paper }, { read }) => {
      const model = await read((ctx) => def.read(ctx, id));
      return { pdf: await renderPdf(def.layout(model, paper), paper, def.title(model)), looks: def.looks?.(model) ?? [] };
    },
  });
}
