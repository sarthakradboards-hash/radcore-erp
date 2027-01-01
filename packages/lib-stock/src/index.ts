// lib-stock's entry (ADR-001 §2): its services, for the api's route file and for other libraries.
export {
  addCategory, addItem, addItemPicture, batchNumbers, batchOwners, changeItem, checkQuantity, dropItemPicture, getItemById, itemFlags, itemIdsNamed, itemLabels, itemPictureUrls, serviceItems, listCategories,
  listItemsPage, movementBatches, purchasePrices, listUnits, renameCategory,
} from './services/items.ts';
export { quantityFits } from './rules/quantity.ts';
export { freeStock, onHand, quantitiesAt, sellableOnHand } from './services/on-hand.ts';
export { findItems, findUnits } from './services/find.ts';
export { unitSaleLine } from './services/unit-sale.ts';
export { listChannelItemsNow, mapChannelItemNow, noteChannelVariants } from './services/channel-items.ts';
export { channelStockStatusNow, markStockDirty, SHOPIFY_LOCATION, SHOPIFY_PLACES } from './services/channel-marks.ts';
export { SHOPIFY_ADMIN_TOKEN, shopifyPushJob, SHOPIFY_PUSH, type ShopifyPushDeps } from './services/channel-stock.ts';
export { revaluesOf } from './services/revalues.ts';
export { dearestCost, receivedUnits, revaluedUnits, shared } from './engine/unit-cost.ts';
export { getUnitById, listMovements, listPositions, listUnitsPage, stockValuation } from './services/stock-reads.ts';
export { stockDocumentNumbers } from './services/document-numbers.ts';
export { listShortItems, shortItemCount } from './services/below-minimum.ts';
export { stockReportExports } from './services/report-exports.ts';
export { checkSheetItems, writeSheetItems, type SheetItem } from './services/item-import.ts';
export {
  openingApprovalSpec, openingBalanceById, openingBalanceLinesPage, openingBalancesPage, vyaparOpeningBalances, vyaparOpeningStock,
} from './services/opening.ts';
export { closeOpeningImport } from './services/opening-close.ts';
export { openingBalanceAccountsPage } from './services/opening-balances.ts';
export { refuseUnstocked, SELL_DAMAGED_UNITS, unstockedItems } from './engine/units.ts';
export { stockBooksFigures } from './services/books-check.ts';
export { booksProblems } from './rules/books.ts';
export { averageCost } from './services/cost.ts';
export { listKinds, setKindLabel } from './services/location-kinds.ts';
export { addPlace, checkPlace, isServiceBay, listPlaces, updatePlace } from './services/locations.ts';
export { placeNames } from './services/moves-lines.ts';
export { stockSheets } from './sheets.ts';
export {
  chassisNumbers, postUnitEvents, releasePromises, serialKey, soldCondition, soldUnits, unitFor, unitsChangedAfter, unitOwners,
  chassisKey, otherSpellings, spelledOtherwise, type InUnitEvent, type MoveUnitEvent, type OutUnitEvent,
  type UnitChange, type UnitOnLine,
} from './engine/units.ts';
export {
  addTransfer, cancelTransferNow, dropTransfer, fittedPicks, getTransferById, listTransfersPage, requalifyTransfer, transferForJob,
  TRANSFER_SERIES,
} from './services/transfers.ts';
export {
  addCount, askCountApproval, cancelCountNow, changeCount, COUNT_SERIES, countApprovalSpec, dropCount, getCountById, listCountsPage,
} from './services/counts.ts';
export {
  addAdjustment, ADJUSTMENT_SERIES, adjustmentApprovalSpec, askAdjustmentApproval, cancelAdjustmentNow, changeAdjustment, dropAdjustment,
  getAdjustmentById, listAdjustmentsPage,
} from './services/adjustments.ts';
export {
  addChallan, cancelChallanNow, getChallanById, JOB_WORK_CHALLAN_SERIES, JOB_WORK_RETURN_DAYS, listChallansPage,
} from './services/job-work-challans.ts';
export { addReceipt, cancelReceiptNow, getReceiptById, JOB_WORK_RECEIPT_SERIES, listReceiptsPage } from './services/job-work-receipts.ts';
export { jobWorkLinesFor } from './services/job-work-lines.ts';
export { jobWorkChargesByLine } from './services/job-work-charges.ts';
export { jobWorkChallanPrint } from './print/challan.ts';
export { NEGATIVE_STOCK, batchKey, holdStock, postStock, reverseStock, type BatchIn, type BatchOut, type PostedMovement, type StockIn, type StockOut, type StockPosting, type StockRevalue, type StockTransfer } from './engine/stock.ts';

// This library's settings and number series, for apps/api's catalogue (RAD-132, ADR-001 §8c).
import type { Series, SettingDef } from '@radcore/lib-platform';
import { NEGATIVE_STOCK as negative } from './engine/stock.ts';
import { SELL_DAMAGED_UNITS as sellDamaged } from './engine/units.ts';
import { KIND_LABELS } from './location-kinds.ts';
import { ADJUSTMENT_SERIES as adjusted } from './services/adjustments.ts';
import { COUNT_SERIES as counted } from './services/counts.ts';
import { JOB_WORK_CHALLAN_SERIES as sent, JOB_WORK_RETURN_DAYS as returnDays } from './services/job-work-challans.ts';
import { JOB_WORK_RECEIPT_SERIES as received } from './services/job-work-receipts.ts';
import { TRANSFER_SERIES as moved } from './services/transfers.ts';
import { SHOPIFY_LOCATION, SHOPIFY_PLACES } from './services/channel-marks.ts';
export const settings: readonly SettingDef<unknown>[] = [negative, sellDamaged, returnDays, SHOPIFY_PLACES, SHOPIFY_LOCATION, ...Object.values(KIND_LABELS)];
export const series: readonly Series[] = [moved, counted, adjusted, sent, received];
