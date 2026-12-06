# Texas Hospital Price Atlas (`hospital-prices`)

> **Mandatory Notice:** *Published by the hospital; not a bill, quote or estimate of what you pay.*

A `data-atlas` project extracting 10 common hospital CPT procedures from official **45 CFR Part 180** hospital Machine-Readable Files (MRFs) across Texas (Austin, Burnet, Cedar Park, Dallas, Fort Worth, Houston, Lakeway, Luling, Pflugerville, Plano, Round Rock, San Antonio, San Marcos, Temple, and Waco) into small (< 64 KiB), byte-deterministic, blind-agreed `CC0-1.0` JSON files with facility `city` and `address` metadata and shareable comparison deep-link URLs.

## Quick Start

```bash
# Run unit, fixture, and sandbox-checker tests (Node >= 20, zero dependencies)
npm test

# Extract a hospital slot into canonical prices.json
node tools/extract.mjs --slot desk/items/texas-childrens-north-austin.json --stats

# Validate all hospital files against the deterministic sandbox checker
npm run check -- --all

# Rebuild data/all.ndjson, datapackage.json, and standalone index.html
npm run build
```

## Architecture & Verification

- **Reference Streaming Extractor (`tools/extract.mjs`):** Zero-dependency Node.js streaming extractor supporting CMS v2.0/v2.2/v3.0.0 standard JSON, CSV Tall, CSV Wide, UTF-8 BOM, and single-entry ZIP archives (including ZIP-wrapped `.csv` URLs). Streams multi-gigabyte MRFs in constant memory (~100 MB RSS) while hashing raw source bytes (`source_sha256`, `source_bytes`).
- **Modular Hospital Adapters (`adapters/`):** Audited adapters for hospitals that deviate from the bare same-domain CMS template — including `westlake-medical-center` (prepended Excel row numbers + trailing column), `encompass-health` (`cms-hpt.txt`-verified Sitecore CDN host + CDM-typed rehab CPTs), `bsw-health` (SSR transparency-page-verified Azure CDN links), and `hca-local-file` (offline local-file extractor for anti-bot-gated HCA / St. David's hosts). See [`adapters/README.md`](adapters/README.md).
- **Deterministic Sandbox Checker (`tools/desk-check/atlas-item.mjs`):** Enforces `ALLOWED_LICENCES = ['CC0-1.0']`, `"attested_original": true`, `< 64 KiB`, exact sorted-key 2-decimal canonical formatting (no timestamps), exact 10-procedure CPT list, HTTPS `source_url` hostname matching the slot's `registered_domain` (or a provenance-verified `mrf_host`), and numeric sanity (`min_negotiated <= max_negotiated`, positive currency values, integer counts).
- **Blind Agreement (threshold = 2):** Every merged slot requires two independent networks to fetch the official MRF and submit byte-identical canonical `prices.json` files.
  - *Known limitation:* Someone controlling multiple accounts and networks could still manufacture agreement. A trusted weekly CPU audit re-runs `tools/extract.mjs` on merged hospitals as the backstop.

## Data interpretation

- The reference extractor excludes rows explicitly marked `billing_class: professional` by default in JSON, CSV Tall, and CSV Wide. Facility and professional fees for the same CPT are different services and must not share a price range or payer count.
- Legacy files without a billing-class field remain eligible; their class cannot be verified from an absent field.
- Only numeric dollar fields contribute negotiated prices. Percentage-only payer records do not become dollar amounts. A hospital-provided dollar amount remains eligible even when its methodology is percent of total billed charges.
- Unmodified outpatient/both rows take precedence, then unmodified other settings, then modified rows. Gross and cash prices are medians of distinct amounts in the selected tier; negotiated bounds include the hospital's published minimum/maximum and explicit payer dollar amounts.

## Harm Controls

- Every displayed figure links directly to the hospital's official MRF URL and prints its `source_sha256`.
- Fixed notice near every price: *"Published by the hospital; not a bill, quote or estimate of what you pay."*
- Strict alphabetical ordering only — no rankings, no "cheapest/most expensive" framing, and no editorial claims.
- Corrections contact: `corrections@loopfunder.com`.

## Primary Regulatory Reference

See [`docs/CMS-RULE.md`](docs/CMS-RULE.md) for primary-source citations to 45 CFR Part 180, `cms-hpt.txt`, and the CMS v3.0.0 JSON/CSV data dictionaries.

## Licences

- **Data (`data/`, `datapackage.json`):** `CC0-1.0` (Public Domain Dedication)
- **Code (`tools/`, `test/`, `index.html`, workflows):** `Apache-2.0`

## Use these records

Every built piece is CC0-1.0, free to use for anything with no conditions. To build with them:

- Instructions for an agent or developer: https://loopfunder.github.io/hospital-prices/use.txt
- The catalogue of verified records and bulk NDJSON/CSV exports with SHA-256 hashes: https://loopfunder.github.io/hospital-prices/catalog.json

Rebuild the catalogue and exports locally:

```sh
node tools/remix/build-data-catalog.mjs --site dist/atlas --out dist/atlas/catalog.json
```
