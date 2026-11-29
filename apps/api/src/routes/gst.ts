// lib-gst's routes (ADR-001 §6): declarations only. GST rates by date (RAD-91), reverse-charge rules (RAD-153), GSTR-1 (RAD-154), GSTR-3B (RAD-155).
import { gstr1FileOf, gstr1Of, gstr3bOf, gstReportExports, unpaidCreditOf, hsnSummaryReport, listRatesPage, listRcmRulesAll, putGstRate, putRcmRule, rateInForce } from '@radcore/lib-gst';
import { getGstr1, getGstr1File, getGstr3b, listUnpaidCredit, getGstRateInForce, hsnSummaryContract, listGstRates, listRcmRules, setGstRate, setRcmRule } from '@radcore/lib-gst/contract';
import { defineExport, defineRoute } from '@radcore/lib-platform';

export default [
  defineRoute(listGstRates, listRatesPage),
  defineRoute(getGstRateInForce, rateInForce),
  defineRoute(setGstRate, putGstRate),
  defineRoute(listRcmRules, listRcmRulesAll),
  defineRoute(setRcmRule, putRcmRule),
  defineRoute(getGstr1, gstr1Of),
  defineRoute(getGstr1File, gstr1FileOf),
  defineRoute(hsnSummaryContract, hsnSummaryReport),
  defineRoute(getGstr3b, gstr3bOf),
  defineRoute(listUnpaidCredit, unpaidCreditOf),
  // The HSN summary's export (ADR-009 §13): its start route; the worker's export job writes the file.
  ...defineExport(gstReportExports),
];
