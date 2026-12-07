/**
 * IRS 501(r) Charity Care / Financial Assistance Policy registry loader,
 * schema validator, and compiler for loopfunder/hospital-prices.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
export const REPO_ROOT = resolve(__dirname, '..');

export const TAX_STATUSES = Object.freeze([
  'nonprofit_501r',
  'public_district',
  'for_profit'
]);

export const CHARITY_CARE_FIELDS = Object.freeze([
  'agb_cap_applies',
  'application_window_days',
  'discount_fpl_pct',
  'fap_url',
  'fap_verified',
  'free_care_fpl_pct',
  'hospital_id',
  'hospital_name',
  'notes',
  'source_sha256',
  'source_url',
  'state',
  'tax_status',
  'verified_at'
]);

const SHA256_RE = /^[a-f0-9]{64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function sortKeysDeep(value) {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortKeysDeep(value[key]);
    }
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(sortKeysDeep(value), null, 2) + '\n';
}

function isValidHttpsUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('https://')) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && Boolean(u.hostname);
  } catch {
    return false;
  }
}

export function validateCharityCareRecord(record, knownHospital = null) {
  const errors = [];
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return ['Record must be a plain JSON object'];
  }

  for (const field of CHARITY_CARE_FIELDS) {
    if (!(field in record)) {
      errors.push(`Missing required field: ${field}`);
    }
  }

  if (typeof record.hospital_id !== 'string' || !record.hospital_id.trim()) {
    errors.push('hospital_id must be a non-empty string');
  }
  if (typeof record.hospital_name !== 'string' || !record.hospital_name.trim()) {
    errors.push('hospital_name must be a non-empty string');
  }
  if (knownHospital) {
    if (record.hospital_id !== knownHospital.hospital_id) {
      errors.push(`hospital_id mismatch: expected ${knownHospital.hospital_id}`);
    }
    if (record.hospital_name !== knownHospital.hospital_name) {
      errors.push(`hospital_name mismatch for ${record.hospital_id}`);
    }
    const expectedState = knownHospital.state || 'TX';
    if (record.state !== expectedState) {
      errors.push(`state mismatch for ${record.hospital_id}: expected ${expectedState}, got ${record.state}`);
    }
  }

  if (!TAX_STATUSES.includes(record.tax_status)) {
    errors.push(`Invalid tax_status "${record.tax_status}"`);
  }

  if (typeof record.fap_verified !== 'boolean') {
    errors.push('fap_verified must be a boolean');
  }
  if (typeof record.agb_cap_applies !== 'boolean') {
    errors.push('agb_cap_applies must be a boolean');
  }

  if (record.fap_url !== null && !isValidHttpsUrl(record.fap_url)) {
    errors.push(`fap_url must be null or valid https:// URL (${record.fap_url})`);
  }

  if (!isValidHttpsUrl(record.source_url)) {
    errors.push(`source_url must be a valid https:// URL (${record.source_url})`);
  }

  if (record.source_sha256 !== null && (typeof record.source_sha256 !== 'string' || !SHA256_RE.test(record.source_sha256))) {
    errors.push(`source_sha256 must be null or lowercase 64-char hex`);
  }

  if (
    record.free_care_fpl_pct !== null &&
    (!Number.isInteger(record.free_care_fpl_pct) || record.free_care_fpl_pct <= 0 || record.free_care_fpl_pct > 1000)
  ) {
    errors.push(`free_care_fpl_pct must be null or integer 1..1000`);
  }

  if (
    record.discount_fpl_pct !== null &&
    (!Number.isInteger(record.discount_fpl_pct) || record.discount_fpl_pct <= 0 || record.discount_fpl_pct > 1000)
  ) {
    errors.push(`discount_fpl_pct must be null or integer 1..1000`);
  }

  if (
    record.free_care_fpl_pct !== null &&
    record.discount_fpl_pct !== null &&
    record.free_care_fpl_pct > record.discount_fpl_pct
  ) {
    errors.push(`free_care_fpl_pct (${record.free_care_fpl_pct}) cannot exceed discount_fpl_pct (${record.discount_fpl_pct})`);
  }

  if (
    record.application_window_days !== null &&
    (!Number.isInteger(record.application_window_days) || record.application_window_days < 0 || record.application_window_days > 2000)
  ) {
    errors.push(`application_window_days must be null or non-negative integer`);
  }

  if (typeof record.notes !== 'string' || !record.notes.trim()) {
    errors.push('notes must be a non-empty string');
  }

  if (typeof record.verified_at !== 'string' || !DATE_RE.test(record.verified_at)) {
    errors.push('verified_at must be YYYY-MM-DD');
  }

  return errors;
}

export function loadHospitalManifest(rootDir = REPO_ROOT) {
  const dir = join(rootDir, 'data', 'hospitals');
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f !== 'index.json')
    .sort();
  const map = new Map();
  for (const file of files) {
    const raw = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    map.set(raw.hospital_id, raw);
  }
  return map;
}

export function loadCharityCareRecords(rootDir = REPO_ROOT) {
  const hospitalMap = loadHospitalManifest(rootDir);
  const ccDir = join(rootDir, 'data', 'charity-care');
  if (!existsSync(ccDir)) {
    throw new Error(`Missing charity-care directory: ${ccDir}`);
  }

  const files = readdirSync(ccDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  const records = [];
  const errors = [];
  const seen = new Set();

  for (const file of files) {
    const id = file.replace(/\.json$/, '');
    const record = JSON.parse(readFileSync(join(ccDir, file), 'utf8'));
    seen.add(id);
    const known = hospitalMap.get(id) ?? null;
    if (!known) {
      errors.push(`${file}: unknown hospital_id not present in data/hospitals/`);
    }
    const recErrors = validateCharityCareRecord(record, known);
    for (const err of recErrors) {
      errors.push(`${file}: ${err}`);
    }
    records.push(record);
  }

  for (const [id] of hospitalMap) {
    if (!seen.has(id)) {
      errors.push(`Missing charity-care record for hospital: ${id}`);
    }
  }

  if (errors.length > 0) {
    const err = new Error(`Charity-care validation failed:\n  - ${errors.join('\n  - ')}`);
    err.validationErrors = errors;
    throw err;
  }

  return records;
}

export function loadCharityCareMap(rootDir = REPO_ROOT) {
  const compiledPath = join(rootDir, 'data', 'charity-care.json');
  if (existsSync(compiledPath)) {
    const parsed = JSON.parse(readFileSync(compiledPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.hospitals)) {
      const map = new Map();
      for (const h of parsed.hospitals) {
        map.set(h.hospital_id, h);
      }
      return map;
    }
  }
  const records = loadCharityCareRecords(rootDir);
  const map = new Map();
  for (const r of records) {
    map.set(r.hospital_id, r);
  }
  return map;
}

export function buildCharityCareIndex(rootDir = REPO_ROOT) {
  const records = loadCharityCareRecords(rootDir);
  const sorted = [...records].sort((a, b) => a.hospital_id.localeCompare(b.hospital_id));

  const countsByTaxStatus = {};
  let verifiedFapCount = 0;
  let withFreeTierCount = 0;
  let withDiscountTierCount = 0;

  for (const rec of sorted) {
    countsByTaxStatus[rec.tax_status] = (countsByTaxStatus[rec.tax_status] || 0) + 1;
    if (rec.fap_verified && rec.fap_url) verifiedFapCount += 1;
    if (rec.free_care_fpl_pct !== null) withFreeTierCount += 1;
    if (rec.discount_fpl_pct !== null) withDiscountTierCount += 1;
  }

  const payload = {
    schema_version: 'charity-care-v1',
    generated_at: sorted.reduce((acc, r) => (r.verified_at > acc ? r.verified_at : acc), '2026-01-01'),
    hospital_count: sorted.length,
    summary: {
      counts_by_tax_status: countsByTaxStatus,
      verified_fap_url_count: verifiedFapCount,
      confirmed_free_care_fpl_count: withFreeTierCount,
      confirmed_discount_fpl_count: withDiscountTierCount
    },
    hospitals: sorted
  };

  const outPath = join(rootDir, 'data', 'charity-care.json');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, canonicalJson(payload), 'utf8');
  return payload;
}

function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has('--build')) {
    const payload = buildCharityCareIndex(REPO_ROOT);
    console.log(
      `[charity-care] built data/charity-care.json (${payload.hospital_count} hospitals, ${payload.summary.verified_fap_url_count} verified FAP URLs)`
    );
    return;
  }
  const records = loadCharityCareRecords(REPO_ROOT);
  const compiledPath = join(REPO_ROOT, 'data', 'charity-care.json');
  if (!existsSync(compiledPath)) {
    throw new Error('Missing compiled data/charity-care.json (run node tools/charity-care.mjs --build)');
  }
  const compiled = JSON.parse(readFileSync(compiledPath, 'utf8'));
  if (compiled.hospital_count !== records.length) {
    throw new Error(`data/charity-care.json hospital_count (${compiled.hospital_count}) != ${records.length}`);
  }
  console.log(`[charity-care] PASS (${records.length} hospitals verified)`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
