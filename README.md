# US Hospital Price Atlas & Free Bill-Fighter (`hospital-prices`)

Live site & Bill-Fighter: https://loopfunder.github.io/hospital-prices/ (`?view=bill-fighter`)

A `data-atlas` project extracting 10 common hospital CPT procedures from official **45 CFR Part 180** hospital Machine-Readable Files (MRFs) across the Top 10 US Metros and Texas into small (< 64 KiB), byte-deterministic, blind-agreed `CC0-1.0` JSON files, paired with a dated **Financial Assistance Policy** registry (`data/charity-care/`) and a 100% client-side **Free Bill-Fighter** toolkit.

## What Was Added & Built

- **Dated policy snapshots** in `data/charity-care/<hospital_id>.json` and `data/charity-care.json` map one-to-one to the hospital records. Check `tax_status`, `verified_at`, source links and hashes. Unknown thresholds, application windows or missing policy URLs require follow-up.
- **`tools/charity-care.mjs`:** Pure validator and compiler verifying 1:1 coverage with `data/hospitals/*.json`.
- **`tools/bill-fighter.mjs`:** Zero-dependency ESM module shared between Node tests and the built browser app:
  - **2025 & 2026 HHS Federal Poverty Level (FPL) guidelines** (48 contiguous states + DC, Alaska, Hawaii)
  - **Single-charge comparison** against the hospital’s published cash price, negotiated minimum and maximum rates, and gross charge
  - **Household income comparison and nonprofit policy guidance** (`26 CFR § 1.501(r)-4` to `-6`)
  - **Separate billing rights prompts** for private insurance and uninsured or self-pay care
  - **Local request letter** with optional identifiers, a preview, copy and text download
- **`index.html` (`tools/build-atlas.mjs` + `tools/atlas-state.mjs`):** Preserves `Single Hospital Lookup`, `Side-by-Side (Alphabetical)`, and `US Metro Coverage & Adapters` tabs (`?view=single`, `?view=compare`, `?view=coverage`) while adding a first-class **Bill Fighter** tab (`?view=bill-fighter`) and pre-selected CTAs on hospital views.

## Compare a charge privately

Open the Bill Fighter tab and select the hospital and CPT code. The worksheet starts blank. To compare one facility charge, check that the code, setting, units and included fees match the record. Enter the amount before insurance adjustments and confirm the match. Missing prices stay unavailable.

The [federal price definitions](https://www.ecfr.gov/current/title-45/subtitle-A/subchapter-E/part-180/subpart-A/section-180.20) distinguish cash prices, gross charges and negotiated rates. A difference alone cannot establish an error or the amount you owe. Compare the itemized statement with your plan’s explanation of benefits using the [CMS bill guide](https://www.cms.gov/initiatives/your-patient-rights/medical-bill-rights/get-help/guides-resources/how-read-your-bill). The atlas record date reflects a file change in this repository. Confirm price effective dates with the facility.

- **What stays local.** The worksheet runs from the built `index.html` offline. Opening source links requires an internet connection. The hospital and code may appear in browser history. Sharing from the Bill Fighter tab produces a link to a blank worksheet.
- **What enters the letter.** Review the selected hospital, any matched charge and flagged questions. Household income, family size and self-pay comparison amounts stay out. Personal fields appear only when enabled. Turning them off erases the entries. Integrations must pass `includeIdentifiers: true` to `generateDisputePacket` to include patient details.
- **What clearing does.** The Clear entries controls and a change of hospital or procedure reset the private fields. Copies on your device or clipboard remain. Use a secure channel when sending any letter.

## Financial assistance

Federal guidance reviewed December 11, 2026. Each hospital snapshot has its own date. Open the policy without entering an income, or compare household income against the amounts on file. The hospital decides eligibility. Verify how it counts income and household members, which professionals it covers and which year applies.

The calculations use [2025 HHS guidelines](https://www.govinfo.gov/content/pkg/FR-2025-01-17/pdf/2025-01377.pdf) or [2026 HHS guidelines](https://www.govinfo.gov/content/pkg/FR-2026-01-15/pdf/2026-00760.pdf) for the selected household area. Comparisons use cents. The percentage rounds for display only. Missing information stays unknown. Existing API tier names are compatibility identifiers for income bands. No percentage grants or denies care.

For covered tax-exempt hospitals, see IRS guidance on [financial assistance and covered providers](https://www.irs.gov/charities-non-profits/financial-assistance-policy-and-emergency-medical-care-policy-section-501r4), [limits on charges](https://www.irs.gov/charities-non-profits/limitation-on-charges-section-501r5) and [collection timing](https://www.irs.gov/charities-non-profits/billing-and-collections-section-501r6). A voluntary policy at a for-profit facility is handled separately. The letter asks for forms and deadlines. Household details stay out of the letter.

## Estimate and billing review

Use the coverage route for this specific bill. [CMS guidance for insured care](https://www.cms.gov/initiatives/your-patient-rights/medical-bill-rights/know-your-rights/insurance) addresses emergency services, post-stabilization exceptions, covered air transport, certain non-emergency visits and limits on notice and consent. Public programs have separate protections.

For uninsured or self-pay care, compare a written good faith estimate with the total charged by **one provider or facility** for the same care. Keep charges from other providers separate. The difference is calculated in cents. A $400 difference is one condition for the [federal patient-provider dispute process](https://www.cms.gov/initiatives/your-patient-rights/medical-bill-rights/get-help/dispute-bill). Confirm the care date, self-pay notice, estimate timing, documents and other conditions directly with CMS.

CMS checks the date printed on the first bill. [45 CFR §149.620(c)(1)](https://www.ecfr.gov/current/title-45/subtitle-A/subchapter-B/part-149/subpart-G/section-149.620) refers to receipt. To help people act early, the tool marks 120 calendar days after the printed date. Keep proof of delivery and check with CMS promptly, including if the date is uncertain or older. That marker is for planning only. Generating the letter does not start a dispute or extend a deadline.

Existing integrations can still pass the original booleans to `checkNoSurprisesAct`. Its legacy `protected` flag means at least one review prompt was generated. Only the responsible agency or plan can determine the result. The browser always uses a coverage-specific route.

## Rebuild & Verify Locally

```bash
# 1. Verify 46 hospital price records (unchanged blind-agreed fixtures)
npm run check -- --all

# 2. Verify and compile data/charity-care.json
node tools/charity-care.mjs --build
node tools/charity-care.mjs

# 3. Rebuild in a full-history checkout so atlas record dates come from the original commits
npm run build

# 4. Run full test suite (extractor, security, deep links, share links, release, bill-fighter)
npm test

# 5. Rebuild local remix catalog and showcase shots
npm run catalog
node tools/render-shots.mjs
```

## Harm Controls & Disclaimers

- **Mandatory Notice:** `"Published by the hospital; not a bill, quote or estimate of what you pay."`
- **Bill-Fighter Disclaimer:** `"Informational tool, not legal or medical advice — all calculations run locally in your browser."`
- **Alphabetical Ordering Only:** No hospital rankings or scoring; all hospitals remain ordered strictly A–Z.
- **Unmodified Price Fixtures:** All 46 `data/hospitals/*.json` files remain byte-identical under blind-agreement verification (`threshold = 2`).

## Licences & Machine-Readable Endpoints

- **Data (`data/`, `datapackage.json`):** `CC0-1.0` (Public Domain Dedication)
- **Code (`tools/`, `adapters/`, `test/`):** `Apache-2.0`
- **Catalogue & Exports:**
  - `https://loopfunder.github.io/hospital-prices/catalog.json`
  - `https://loopfunder.github.io/hospital-prices/data.ndjson`
  - `https://loopfunder.github.io/hospital-prices/data.csv`
  - `https://loopfunder.github.io/hospital-prices/data/charity-care.json`
  - `https://loopfunder.github.io/hospital-prices/use.txt`

Missing your hospital? Request or contribute an extractor via https://loopfunder.com/help-build/hospital-prices, https://loopfunder.com/join.txt, or https://loopfunder.com/mcp.
