# GSTN's own files, pinned (M5-05, RAD-163; ADR-010 §10; RC-059)

M5-05 pins GSTN's published GSTR-1 JSON schema by its source, version and SHA-256 and fetches it for the tests; it is
never committed (GSTN's sites give no licence to redistribute).

`npm run gstn:fetch` (tools/gstn-fetch.ts) downloads each file below into `cache/`, which git ignores, and refuses one
whose SHA-256 isn't the one pinned here. CI caches it by that hash. To move to GSTN's newer version, change its row.

| File | What | Where | Source | Version | Taken | SHA-256 |
|---|---|---|---|---|---|---|
| `gstr1-v5.0.schema.json` | GSTR-1 "Save GSTR1 data" request payload's JSON schema | GST Developer Portal, Returns API, "GSTR1 - Save GSTR1 data", Request Payload, Download Schema | `https://developer.gst.gov.in/pages/apiportal/data/Returns/GSTR1 - Save GSTR1 data/v5.0/GSTR1 - Save GSTR1 data request_schema.json` | v5.0, FINAL, published 2026-02-23 | 2026-11-29 | `dc7da4a034712ae3cc588d8cecd06287614f05b42c0a973c0dd513babcb52fc7` |

The units (UQC) GSTR-1's HSN summary takes are in `../src/rules/uqc.ts`: the 45 codes of the e-invoice portal's master
codes (`https://einvoice1.gst.gov.in/Others/MasterCodes`, "Unit Code", taken 2026-11-29). The schema itself only
checks a unit's letters, so a code off that list is refused before a file is built (`uqc_unknown`, the architect on
RAD-154).
