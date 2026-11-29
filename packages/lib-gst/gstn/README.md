# GSTN's own files, vendored (M5-05, RAD-163; ADR-010 §10; RC-059)

Kept exactly as GSTN published them, so the GSTR-1 file RadCore builds is checked against GSTN's rules, not ours.
Replace a file only with GSTN's newer version, and update this list in the same change.

| File | What | Source | Version | Taken | SHA-256 |
|---|---|---|---|---|---|
| `gstr1-v5.0.schema.json` | GSTR-1 "Save GSTR1 data" request payload's JSON schema | GST Developer Portal, Returns API, "GSTR1 - Save GSTR1 data", Request Payload, Download Schema: `https://developer.gst.gov.in/pages/apiportal/data/Returns/GSTR1 - Save GSTR1 data/v5.0/GSTR1 - Save GSTR1 data request_schema.json` | v5.0, FINAL, published 2026-02-23 | 2026-11-29 | `dc7da4a034712ae3cc588d8cecd06287614f05b42c0a973c0dd513babcb52fc7` |

The units (UQC) GSTR-1's HSN summary takes are in `../src/rules/uqc.ts`: the 45 codes of the e-invoice portal's master
codes (`https://einvoice1.gst.gov.in/Others/MasterCodes`, "Unit Code", taken 2026-11-29). The schema itself only
checks a unit's letters, so a code off that list is refused before a file is built (`uqc_unknown`, the architect on
RAD-154).
