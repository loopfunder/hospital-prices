# Austin, TX Hospital Price Atlas — Adapters

The reference streaming extractor (`tools/extract.mjs`) intentionally rejects files that deviate from the bare CMS 45 CFR Part 180 standard JSON/CSV template or host MRFs off the hospital's registered domain without explicit provenance verification.

Modular adapters under `adapters/` handle each verified hospital-specific quirk while preserving:
- Exact raw-byte `source_sha256` and `source_bytes` over the untouched hospital file
- Identical canonical `prices.json` schema (`CC0-1.0`, `attested_original: true`, sorted keys, fixed 2-decimal currency, no timestamps)
- Strict anti-bot compliance (no CAPTCHA, Turnstile, or Vercel Security Checkpoint bypasses)

## Active Automated Adapters

| Adapter | Hospitals | Why Needed | Provenance & Extraction Behavior |
|---|---|---|---|
| `adapters/westlake-medical-center.mjs` | `westlake-medical-center` | Raw CMS v2.0.0 CSV prepends Excel row numbers (`1, 2, 3...`) in column A, uses ALL-CAPS headers, and appends a trailing `WESTLAKE` column. | Strips column A row numbers and trailing `WESTLAKE` column during streaming CSV parsing while hashing the untouched raw HTTP bytes. Leaves `59409` (Vaginal Delivery) as `null` because Westlake Medical Center does not provide obstetric delivery services. |
| `adapters/encompass-health.mjs` | `encompass-health-austin` | `www.encompasshealth.com/cms-hpt.txt` points to Encompass Health's Sitecore CDN (`edge.sitecorecloud.io`), and the CMS v3.0.0 CSV tags 5-digit CPT rows with `code\|1\|type = CDM`. | Fetches `https://www.encompasshealth.com/cms-hpt.txt` on the hospital's registered domain and verifies it explicitly declares the exact `edge.sitecorecloud.io` `mrf-url` before streaming. Accepts exact 5-digit canonical CPT codes typed `CPT`, `HCPCS`, or `CDM`. Leaves omitted acute-care CPT codes (`59409`, `93005`, `99284`) strictly as `null`. |
| `adapters/bsw-health.mjs` | `bsw-medical-center-austin`, `bsw-medical-center-lakeway`, `bsw-medical-center-round-rock` | `www.bswhealth.com/cms-hpt.txt` currently rewrites through Next.js to an HTML document with no plain-text CMS `mrf-url` lines. | Fetches BSW Health's official server-rendered pricing transparency page (`https://www.bswhealth.com/patient-tools/registration-and-billing/estimate-your-cost-of-care`) on `www.bswhealth.com`, verifies the exact `wadcdn.azureedge.net` `*_standardcharges.csv` link is published there, and streams the CMS v3.0.0 CSV. |

## Offline Local-File Adapter (Anti-Bot Gated Hosts)

| Adapter | Hospitals | Status | Usage |
|---|---|---|---|
| `adapters/hca-local-file.mjs` | `st-davids-medical-center`, `heart-hospital-of-austin` | `blocked_by_antibot_challenge` | Both `www.stdavids.com` and `www.hcahealthcare.com` return HTTP 429 Vercel Security Checkpoint (`x-vercel-mitigated: challenge`) on automated requests, and HCA's Azure Blob Storage URLs require short-lived SAS tokens issued from those pages. This atlas never bypasses anti-bot challenges. Anyone who saves an official HCA MRF file in their own browser can run deterministic offline extraction locally: |

```bash
node adapters/hca-local-file.mjs \
  --local-file /path/to/downloaded_standardcharges.json \
  --slot desk/items/st-davids-medical-center.json \
  --source-url https://www.stdavids.com/patients-and-visitors/patient-financial-resources/pricing-estimates-and-information \
  --out data/hospitals/st-davids-medical-center.json --stats
```

`adapters/hca-local-file.mjs` never performs network requests and strips any ephemeral query-string SAS parameters from `--source-url` before writing canonical output.

## Closed Facilities Documented in the Survey Ledger

- **Austin Lakes Hospital (`austin-lakes-hospital`)** — `permanently_closed`: Permanently closed effective **August 5, 2022** per the official notice on `https://www.austinlakeshospital.com/` (behavioral health outpatient programs transitioned to Austin Oaks Hospital). No active CMS MRF exists.
