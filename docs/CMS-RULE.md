# CMS Hospital Price Transparency — Verified Primary-Source Rule Reference

All regulatory citations and schema field names in this document were verified directly against primary CMS sources (`ecfr.gov`, `cms.gov`, `github.com/CMSgov/hospital-price-transparency`, and `github.com/CMSgov/hpt-tool`) on **2026-12-05** (never relied on from memory).

## 1. Regulatory Authority (45 CFR Part 180)

- **Regulation:** **45 CFR Part 180** — *Hospital Price Transparency*.
  - `45 CFR § 180.20`: Definition of hospital.
  - `45 CFR § 180.50`: Requirement to make public a **Machine-Readable File (MRF)** containing all standard charges for all items and services.
  - `45 CFR § 180.50(a)(3)`: Mandatory affirmation/attestation that standard charge information is true, accurate, and complete.
  - `45 CFR § 180.50(d)(6)` (specifically `§ 180.50(d)(6)(i)`): Accessibility requirement for a root-level **`cms-hpt.txt`** discovery file and website footer link.
  - `45 CFR § 180.60`: Requirement for a consumer-friendly display of at least 300 shoppable services (including the 70 CMS-specified shoppable services, or a price estimator tool).
- **CY 2026 OPPS/ASC Final Rule:** Published in the Federal Register on **2025-11-25** (`2025-20907`), updating the CMS MRF Data Dictionary to **v3.0.0** effective **January 1, 2026** (CMS enforcement beginning **April 1, 2026**).
- **Primary Repositories:**
  - Data dictionaries, JSON schema, CSV templates: `https://github.com/CMSgov/hospital-price-transparency`
  - Official CMS TXT Generator, Filename Wizard, and MRF Validator: `https://github.com/CMSgov/hpt-tool` (`https://cmsgov.github.io/hpt-tool/`)

## 2. Root Discovery File: `cms-hpt.txt`

Verified directly from `CMSgov/hpt-tool/src/pages/txt-generator.jsx` (lines 25–29, 424–427):

- **Location:** Exact filename `cms-hpt.txt` in the root directory of each hospital's public website domain (e.g., `https://hospital.example.org/cms-hpt.txt`).
- **Format:** Plain text (`UTF-8`), one stanza per hospital location separated by a blank line, using five exact lowercase hyphenated keys:
  ```text
  location-name: <Hospital Location Name>
  source-page-url: <https://... webpage hosting MRF link>
  mrf-url: <https://... direct URL to the MRF file>
  contact-name: <Point of contact name>
  contact-email: <Point of contact email>
  ```

## 3. CMS Standard MRF Schemas (v2.0 / v2.2 / v3.0.0)

Hospitals must publish their MRF in one of three CMS-standardized layouts: **JSON**, **CSV Tall**, or **CSV Wide**.

### 3.1 Standard JSON Schema (`V3.0.0_Hospital_price_transparency_schema.json`)

Verified directly from `CMSgov/hospital-price-transparency/Machine-readable file/documentation/JSON/schemas/V3.0.0_Hospital_price_transparency_schema.json` (JSON Schema Draft-07):

- **Root attributes (v3.0.0 required):**
  - `hospital_name` (string)
  - `last_updated_on` (ISO `YYYY-MM-DD`)
  - `version` (string, e.g., `"3.0.0"`, `"2.2.0"`, `"2.0.0"`)
  - `location_name` (string[])
  - `hospital_address` (string[])
  - `type_2_npi` (string[], new in v3.0.0)
  - `license_information` (`{ state, license_number? }`)
  - `attestation` (`{ attestation, confirm_attestation, attester_name }` — replaced v2.x `affirmation`)
  - `standard_charge_information` (array of item objects)
- **Each `standard_charge_information[]` item:**
  - `description` (string)
  - `code_information`: array of `{ code: string, type: enum }` where `type` includes `CPT`, `HCPCS`, `MS-DRG`, `DRG`, `APR-DRG`, `NDC`, `RC`, `CDM`, `APC`, `ICD`, etc.
  - `standard_charges`: array of charge objects:
    - `setting`: `"inpatient" | "outpatient" | "both"`
    - `modifier_code` (optional string[])
    - `gross_charge` (positive number, optional — note exact JSON key is `gross_charge`, whereas CSV uses `standard_charge|gross`)
    - `discounted_cash` (positive number, optional)
    - `minimum` (positive number — required when any `payers_information` entry contains `standard_charge_dollar`)
    - `maximum` (positive number — required when any `payers_information` entry contains `standard_charge_dollar`)
    - `payers_information`: array of payer objects:
      - `payer_name`, `plan_name`, `methodology` (`"case rate" | "fee schedule" | "percent of total billed charges" | "per diem" | "other"`)
      - `standard_charge_dollar` (positive number — note exact JSON key is `standard_charge_dollar`, whereas CSV uses `standard_charge|negotiated_dollar`)
      - `standard_charge_percentage` (positive number)
      - `standard_charge_algorithm` (string)
      - v3.0.0 statistical fields replacing v2.x `estimated_amount`: `median_amount`, `10th_percentile`, `90th_percentile`, `count`

> **Important schema nuance discovered in real data:** Under JSON Schema `anyOf`, `gross_charge` and `discounted_cash` are individually optional on a `standard_charges` entry if `payers_information` is present. Some hospitals (e.g., CHRISTUS Santa Rosa Hospital - San Marcos) omit `gross_charge` and `discounted_cash` across their entire CPT/HCPCS JSON file while publishing `minimum`, `maximum`, and `payers_information`.

### 3.2 Standard CSV Tall & Wide Templates (`V3.0.0_Tall_CSV_Format_Template.csv`, `V3.0.0_Wide_CSV_Format_Template.csv`)

Verified directly from `CMSgov/hospital-price-transparency/Machine-readable file/documentation/CSV/templates/`:

- **Row 1 (Hospital Metadata Header):**
  `hospital_name,last_updated_on,version,location_name,hospital_address,license_number|[state],type_2_npi,"<attestation text>",attester_name,...`
- **Row 2 (Hospital Metadata Values):** Corresponding values (column `version` holds `"3.0.0"`, `"2.2.0"`, `"2.0.0"`, etc.).
- **Row 3 (Standard Charge Header):**
  - Shared item columns: `description`, `code|1`, `code|1|type`, (`code|2`, `code|2|type`, ...), `modifiers`, `setting`, `drug_unit_of_measurement`, `drug_type_of_measurement`, `standard_charge|gross`, `standard_charge|discounted_cash`, `standard_charge|min`, `standard_charge|max`, `additional_generic_notes`.
  - **Tall layout:** One row per payer/plan with columns `payer_name`, `plan_name`, `standard_charge|negotiated_dollar`, `standard_charge|negotiated_percentage`, `standard_charge|negotiated_algorithm`, `median_amount`, `10th_percentile`, `90th_percentile`, `count`, `standard_charge|methodology`.
  - **Wide layout:** Payers flattened across columns named `standard_charge|<payer_name>|<plan_name>|negotiated_dollar`, `standard_charge|<payer_name>|<plan_name>|negotiated_percentage`, `standard_charge|<payer_name>|<plan_name>|negotiated_algorithm`, `standard_charge|<payer_name>|<plan_name>|methodology`, etc.

## 4. Reference Procedure Set (10 Common Hospital CPT Codes)

In real hospital MRFs, facilities bill hospital/facility CPT codes rather than global physician+facility codes (for example, hospitals publish facility tracing `93005` rather than global ECG `93000`, and `59409` vaginal delivery only rather than global OB `59400`). The 10 procedures in `tools/procedures.mjs` (`59409`, `70551`, `74177`, `76700`, `80053`, `85025`, `93005`, `93306`, `99283`, `99284`) span obstetrics, MRI, CT, ultrasound, blood labs, cardiology, and emergency visits, and were verified present across all three extracted Austin-metro hospital systems.
