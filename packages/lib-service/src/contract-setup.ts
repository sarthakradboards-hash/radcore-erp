// Workshop setup (ADR-011 §4, §6, §11; W11, RAD-190), re-exported by contract.ts, all under jobs:setup: product types
// and their checklists, models (items with a product type and warranty months), and spare parts (stock items with the
// models they fit). A part's price is its default price-list rate and its photo the item's own picture (lib-stock).
// Like every contract file it imports only zod and lib-common (D5).
import { idString, sessionContract, unitPriceString } from '@radcore/lib-common';
import { z } from 'zod';

const warrantyMonths = () => z.number().int().min(0).max(120);
const typeName = () => z.string().trim().min(1).max(60);
const nameTaken = { '23505:ux_product_types_name_key': { code: 'name_taken', message: 'Another product type already has this name' } } as const;
const noItem = { code: 'unknown_item', message: 'There is no such item' } as const;
const noType = { code: 'unknown_product_type', message: 'There is no such product type' } as const;

/** Every product type with its checklist, and every model, by name. */
export const getServiceSetup = sessionContract('GET', '/service/setup', 'jobs:setup', {
  input: z.object({}),
  output: z.object({
    types: z.array(z.object({ id: idString(), name: z.string(), active: z.boolean(), checklist: z.array(z.string()) })),
    // A model with no product type is asked at intake.
    models: z.array(z.object({ itemId: idString(), sku: z.string(), name: z.string(), productTypeId: idString().nullable(), warrantyMonths: z.number().int() })),
  }),
});

export const createProductType = sessionContract('POST', '/service/product-types', 'jobs:setup', {
  input: z.object({ name: typeName() }), output: z.object({ id: idString() }), errors: ['name_taken'], dbErrors: nameTaken,
});

/** Renamed, or switched off or on: a switched-off type is offered for no new job. */
export const updateProductType = sessionContract('PUT', '/service/product-types/:id', 'jobs:setup', {
  input: z.object({ id: idString(), name: typeName(), active: z.boolean() }), output: z.object({}), errors: ['name_taken'], dbErrors: nameTaken,
});

/** The type's checklist, rewritten whole: 1 to 40 lines of up to 60 characters, in order. */
export const putChecklist = sessionContract('PUT', '/service/product-types/:id/checklist', 'jobs:setup', {
  input: z.object({ id: idString(), items: z.array(z.string().trim().min(1).max(60)).min(1).max(40) }), output: z.object({}),
  errors: ['unknown_product_type'], dbErrors: { '23503:checklist_items_product_type_id_product_types_id_fk': noType },
});

/** An item made a model, or its product type and warranty changed. */
export const putServiceModel = sessionContract('PUT', '/service/models/:itemId', 'jobs:setup', {
  input: z.object({ itemId: idString(), productTypeId: idString().nullable(), warrantyMonths: warrantyMonths() }), output: z.object({}),
  errors: ['unknown_item', 'unknown_product_type'],
  dbErrors: { '23503:service_models_item_id_items_id_fk': noItem, '23503:service_models_product_type_id_product_types_id_fk': noType },
});

/** A type's spare parts, by name, switched off too. */
export const listServiceParts = sessionContract('GET', '/service/parts', 'jobs:setup', {
  input: z.object({ productTypeId: idString() }),
  output: z.object({ parts: z.array(z.object({
    itemId: idString(), sku: z.string(), name: z.string(), warrantyMonths: z.number().int(), active: z.boolean(),
    // None: every model of the type.
    fits: z.array(idString()), price: unitPriceString().nullable(),
  })) }),
});

/** A stock item made a spare part of a type, or changed: the models it fits are rewritten, each of the part's type. */
export const putServicePart = sessionContract('PUT', '/service/parts/:itemId', 'jobs:setup', {
  input: z.object({ itemId: idString(), productTypeId: idString(), warrantyMonths: warrantyMonths(), active: z.boolean(),
    fits: z.array(idString()).max(100) }),
  output: z.object({}), errors: ['unknown_item', 'unknown_product_type', 'model_not_of_type'],
  dbErrors: { '23503:service_parts_item_id_items_id_fk': noItem, '23503:service_parts_product_type_id_product_types_id_fk': noType },
});
