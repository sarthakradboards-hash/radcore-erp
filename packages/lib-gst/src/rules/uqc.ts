// GSTN's unit quantity codes (UQC), as the e-invoice portal's master codes list them (M5-05, RAD-163; the architect on
// RAD-154): GSTR-1's HSN summary takes only these. Taken 2026-11-29 from https://einvoice1.gst.gov.in/Others/MasterCodes;
// see ../../gstn/README.md. OTH is GSTN's own code for a unit not on the list.
export const UQC_CODES = [
  'BAG', // Bags
  'BAL', // Bale
  'BDL', // Bundles
  'BKL', // Buckles
  'BOU', // Billion of units
  'BOX', // Box
  'BTL', // Bottles
  'BUN', // Bunches
  'CAN', // Cans
  'CBM', // Cubic meters
  'CCM', // Cubic centimeters
  'CMS', // Centimeters
  'CTN', // Cartons
  'DOZ', // Dozens
  'DRM', // Drums
  'GGK', // Great gross
  'GMS', // Grammes
  'GRS', // Gross
  'GYD', // Gross yards
  'KGS', // Kilograms
  'KLR', // Kilolitre
  'KME', // Kilometre
  'LTR', // Litres
  'MLT', // Mililitre
  'MTR', // Meters
  'MTS', // Metric ton
  'NOS', // Numbers
  'OTH', // Others
  'PAC', // Packs
  'PCS', // Pieces
  'PRS', // Pairs
  'QTL', // Quintal
  'ROL', // Rolls
  'SET', // Sets
  'SQF', // Square feet
  'SQM', // Square meters
  'SQY', // Square yards
  'TBS', // Tablets
  'TGM', // Ten gross
  'THD', // Thousands
  'TON', // Tonnes
  'TUB', // Tubes
  'UGS', // Us gallons
  'UNT', // Units
  'YDS', // Yards
] as const;

/** Whether `code` is one of GSTN's units. */
export const isUqc = (code: string): boolean => (UQC_CODES as readonly string[]).includes(code);
