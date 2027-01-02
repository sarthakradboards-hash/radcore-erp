// Stored decimals as a person reads them (RAD-99). The API sends rates, prices and percentages at their column's places
// ("1250.500000"); the screens drop the zeros the column adds (e2e on #199 and #230). lib-common's, so the exports
// write them the same way (e2e-2 on #543).
export { asPrice, asQuantity, asWritten } from '@radcore/lib-common';
