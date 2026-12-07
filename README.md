# US Hospital Price Atlas & Free Bill-Fighter (`hospital-prices`)

Live site & Bill-Fighter: https://loopfunder.github.io/hospital-prices/ (`?view=bill-fighter`)

A `data-atlas` project extracting 10 common hospital CPT procedures from official **45 CFR Part 180** hospital Machine-Readable Files (MRFs) across the Top 10 US Metros and Texas into small (< 64 KiB), byte-deterministic, blind-agreed `CC0-1.0` JSON files, paired with a verified **IRS 501(r) Charity Care / Financial Assistance Policy** registry (`data/charity-care/`) and a 100% client-side **Free Bill-Fighter** toolkit.

## What Was Added & Built

- **`data/charity-care/<hospital_id>.json` & `data/charity-care.json`:** 1:1 verified Financial Assistance Policy (FAP) metadata across all 46 hospitals (tax status, verified HTTPS FAP portal/document URLs, direct HTTP 200 SHA-256 hashes, confirmed free/discounted FPL thresholds with `null` where undisclosed, 240+ day application windows, and Amounts Generally Billed cap applicability).
- **`tools/charity-care.mjs`:** Pure validator and compiler verifying 1:1 coverage with `data/hospitals/*.json`.
- **`tools/bill-fighter.mjs`:** Zero-dependency ESM module shared between Node tests and the built browser app:
  - **2025 & 2026 HHS Federal Poverty Level (FPL) guidelines** (48 contiguous states + DC, Alaska, Hawaii)
  - **Price Benchmark Audit** comparing billed charges against published CMS Cash Price, Insured Min–Max Range, and Gross Charge
  - **IRS 501(r) Charity Care Screener** (`26 CFR § 1.501(r)-4` to `-6`)
  - **Federal No Surprises Act Checker** (`42 U.S.C. § 300gg-111`, `§ 300gg-112`, `§ 300gg-136`)
  - **1-Click Itemized Bill & Charity Care Dispute Packet** generator (Copy & `.txt` download, zero uploads)
- **`index.html` (`tools/build-atlas.mjs` + `tools/atlas-state.mjs`):** Preserves `Single Hospital Lookup`, `Side-by-Side (Alphabetical)`, and `US Metro Coverage & Adapters` tabs (`?view=single`, `?view=compare`, `?view=coverage`) while adding a first-class **Bill Fighter** tab (`?view=bill-fighter`) and pre-selected CTAs on hospital views.

## Rebuild & Verify Locally

```bash
# 1. Verify 46 hospital price records (unchanged blind-agreed fixtures)
npm run check -- --all

# 2. Verify and compile data/charity-care.json
node tools/charity-care.mjs --build
node tools/charity-care.mjs

# 3. Rebuild data/all.ndjson, datapackage.json, thumbs/*.svg, and standalone index.html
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
