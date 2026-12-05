# Hospital price sanity audit — December 5, 2026

Audited baseline `fe70d6bbb726533df4991390d7c640cc10906148`. This audit independently streamed all 11 official MRF URLs with Python `csv` / `ijson`, collected target CPT rows, computed source byte counts and SHA-256, and independently aggregated the selected setting/modifier tier without importing the project extractor. Each source hash and all 550 published procedure fields matched. No committed hospital prices need correction.

The source scanner uses seed `20261205:<hospital_id>` for one reservoir sample per available CPT, then seed `20261205:publish:<hospital_id>` to select two CPT samples per hospital for the public receipt. Full source URLs, hashes, billing-class counts, row locators, and unmodified parsed fields for those samples are in [source-samples.json](source-samples.json). CSV record numbers include the three metadata/header records; physical line numbers can differ for quoted multiline values. All source requests used the project's descriptive User-Agent. Initial default Python requests received 403/406 responses for Westlake/Ascension; the descriptive User-Agent recovered every source. This is one network, not another blind-agreement attestation.

| Hospital | Matching charge rows | Random sample CPTs | Source SHA-256 prefix | All fields |
|---|---:|---|---|---|
| ascension-seton-austin | 2827 | 99284, 85025 | `e769cde91f53` | Match |
| ascension-seton-cedar-park | 1446 | 76700, 70551 | `f8f754a6c3ee` | Match |
| bsw-medical-center-austin | 603 | 80053, 59409 | `d2a246381766` | Match |
| bsw-medical-center-lakeway | 758 | 76700, 93005 | `f3ff971f13b9` | Match |
| bsw-medical-center-round-rock | 837 | 76700, 80053 | `73c0572408bf` | Match |
| christus-santa-rosa-san-marcos | 10 | 74177, 99283 | `50243b197b5f` | Match |
| dell-seton-ut | 2355 | 93306, 99283 | `eb66cf17ab11` | Match |
| encompass-health-austin | 14 | 80053, 74177 | `7f0f61a764dd` | Match |
| northwest-hills-surgical | 658 | 93306, 70551 | `89b5a1db7385` | Match |
| texas-childrens-north-austin | 1450 | 74177, 85025 | `711439e40106` | Match |
| westlake-medical-center | 286 | 70551, 99283 | `2c745415cf3b` | Match |

## Confirmed defect and regression

The default reference extraction mixed rows explicitly marked `professional` with `facility`, despite the procedure catalog describing facility services. A controlled two-row fixture reproduces the defect in JSON, CSV Tall and CSV Wide: adding a $50 physician fee to an $800 facility fee changes the negotiated minimum from $500 to $5.69, the gross median from $2,000 to $1,100, and the payer count from one to two. The three new regressions failed before the one-line default change, then passed. The normal extraction path now excludes explicit professional rows; legacy rows with no billing-class field remain eligible because their class cannot be inferred. An explicit library option can still opt out when needed.

All explicit billing classes in the 11 current MRFs' target rows were facility, and files without that field are recorded as unknown. No current committed prices changed, and the audit does not assert that an absent class has been verified. The patch prevents future mixed files from contaminating hospital facility prices.

## CHRISTUS 99284 and percentages

The $5.69 outlier is explicitly published at `standard_charge_information[7255].standard_charges[0]`, `billing_class: facility`, `setting: outpatient`, `minimum: 5.69`, `maximum: 3549`. Its payer row is `Blue Cross Blue Shield Of Texas` / `PPO`, `standard_charge_dollar: 5.69`, `methodology: fee schedule`. It is not an 8% or 42% charge misread. The source also supplies percentage-only payers; they contribute neither dollar amounts nor dollar-rate payer counts. The 29 dollar-rate payer plans remain correct.

A source-row fixture and regression preserve that exact $5.69–$3,549 range, 29 plans, and null gross/cash values. The source's `estimated_discounted_cash` is not substituted for its absent `discounted_cash`. Other hospitals publish dollar values with a `percent of total billed charges` methodology; a populated dollar field is still a dollar value, so rejecting every row with that methodology would incorrectly remove real data.

![Local rebuilt atlas, CHRISTUS CPT 99284](christus-99284-desktop.png)

Screenshot: local rebuilt atlas in desktop headless Chrome, 1440 px wide. It documents the retained source outlier and provenance display; it is not evidence of a physical mobile device test. The audit browser process and its only page were closed after capture.

## Validation

- `npm test`: 14 passing tests (baseline 10, three red→green mixed-billing regressions, one real-source characterization regression).
- `npm run check -- --all`: all 11 canonical hospital files pass.
- `npm run build`: completes without changing generated files.
- Independent audit: all 11 complete source byte counts and SHA-256 values match committed source receipts; all 550 output fields match; two reproducibly random source samples per hospital retained publicly.

The Python scanner tolerated replacement characters in text labels because the official Encompass file contains non-UTF-8 bytes; its raw source hash was computed before text decoding. No price/code fields were inferred from those labels. Full independent scripts and exhaustive matched-row receipts are retained in the task's local `outputs/targeted-audits-2026-12-05/data/` artifacts. No real device was used for this data audit.
