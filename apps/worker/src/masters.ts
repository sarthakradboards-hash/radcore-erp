// The masters workbook (RAD-92, ADR-001 §8b): joined here, where every module may be imported, so the export job's
// reach names them; the api's start route needs only the contract.
import { workbookOf } from '@radcore/lib-platform';
import { mastersExport } from '@radcore/lib-platform/contract';
import { hrSheets } from '@radcore/lib-hr';
import { stockSheets } from '@radcore/lib-stock';

export const masters = workbookOf(mastersExport, [...stockSheets, ...hrSheets]);
