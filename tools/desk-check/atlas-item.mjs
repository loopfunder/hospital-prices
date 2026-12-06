#!/usr/bin/env node
/**
 * Deterministic sandbox checker for `data-atlas` / `hospital-prices` submissions.
 *
 * Enforces:
 * - ALLOWED_LICENCES = ['CC0-1.0'] only
 * - attested_original === true
 * - File size < 64 KiB (65,536 bytes), valid UTF-8, trailing newline
 * - Exact canonical serialization (sorted keys, fixed 2-decimal currency numbers, no timestamps)
 * - Exact 10-procedure CPT code set
 * - source_url uses HTTPS and its hostname equals the slot's registered_domain
 * - Positive currency amounts, min_negotiated <= max_negotiated, integer payer_rate_count
 */

import fs from 'node:fs';
import path from 'node:path';
import { PROCEDURE_CODES } from '../procedures.mjs';
import { serializeCanonicalPrices } from '../canonical.mjs';

export const ALLOWED_LICENCES = Object.freeze(['CC0-1.0']);
export const MAX_BYTES = 65536;

const REQUIRED_TOP_KEYS = Object.freeze([
  'attested_original',
  'hospital_id',
  'hospital_name',
  'licence',
  'procedures',
  'source_bytes',
  'source_sha256',
  'source_url',
  'template_version'
]);

const REQUIRED_SLOT_MATCH_OPTIONAL_KEYS = Object.freeze([
  'address',
  'city'
]);

const OPTIONAL_TOP_KEYS = Object.freeze([
  'address',
  'city',
  'metro',
  'state'
]);

const ALLOWED_TOP_KEY_SET = new Set([...REQUIRED_TOP_KEYS, ...OPTIONAL_TOP_KEYS]);

const EXPECTED_PROC_KEYS = Object.freeze([
  'cash_price',
  'gross_charge',
  'max_negotiated',
  'min_negotiated',
  'payer_rate_count'
]);

const MAX_PLAUSIBLE_DOLLAR = 10_000_000;

function isValidCurrencyOrNull(val) {
  if (val === null) return true;
  if (typeof val !== 'number' || !Number.isFinite(val)) return false;
  if (val <= 0 || val > MAX_PLAUSIBLE_DOLLAR) return false;
  // At most 2 decimal places
  return Math.abs(Math.round(val * 100) - val * 100) < 1e-6;
}

function getAllowedSourceHosts(slot) {
  const hosts = new Set();
  if (!slot) return hosts;
  if (slot.registered_domain) {
    hosts.add(slot.registered_domain.toLowerCase());
  }
  // Allow an explicitly declared CDN host ONLY when the slot records a provenance
  // pointer (cms-hpt.txt or official transparency page) hosted over HTTPS on the
  // hospital's own registered_domain.
  if (slot.mrf_host && slot.registered_domain) {
    const via = slot.mrf_host_verified_via;
    const proofUrlStr =
      via === 'cms-hpt.txt'
        ? slot.cms_hpt_url
        : via === 'official_transparency_page'
          ? slot.source_page_url
          : null;
    if (proofUrlStr) {
      try {
        const proofUrl = new URL(proofUrlStr);
        if (
          proofUrl.protocol === 'https:' &&
          proofUrl.hostname.toLowerCase() === slot.registered_domain.toLowerCase()
        ) {
          hosts.add(slot.mrf_host.toLowerCase());
        }
      } catch {
        // Invalid proof URL -> do not allow CDN host
      }
    }
  }
  return hosts;
}

export function validateAtlasItem(rawInput, slot) {
  const errors = [];
  const buf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(String(rawInput), 'utf8');

  if (buf.length === 0) {
    return { ok: false, errors: ['Submission is empty'] };
  }
  if (buf.length >= MAX_BYTES) {
    errors.push(`Submission size ${buf.length} bytes must be strictly less than ${MAX_BYTES} bytes (64 KiB)`);
  }

  const text = buf.toString('utf8');
  if (!text.endsWith('\n')) {
    errors.push('Canonical file must end with a single LF trailing newline');
  }
  if (text.includes('\r')) {
    errors.push('Canonical file must use LF line endings (no CR bytes)');
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, errors: [`Invalid JSON: ${err.message}`] };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, errors: ['Root JSON value must be an object'] };
  }

  // Exact allowed top-level keys (rejects timestamps or extraneous fields)
  const actualTopKeys = Object.keys(parsed).sort();
  const missingTopKeys = REQUIRED_TOP_KEYS.filter((k) => !Object.prototype.hasOwnProperty.call(parsed, k));
  const extraTopKeys = actualTopKeys.filter((k) => !ALLOWED_TOP_KEY_SET.has(k));
  if (missingTopKeys.length > 0 || extraTopKeys.length > 0) {
    errors.push(
      `Top-level keys mismatch: missing [${missingTopKeys.join(', ')}], unexpected [${extraTopKeys.join(', ')}]`
    );
  }

  // Licence & attestation
  if (!ALLOWED_LICENCES.includes(parsed.licence)) {
    errors.push(`Invalid licence "${parsed.licence}"; allowed: ${ALLOWED_LICENCES.join(', ')}`);
  }
  if (parsed.attested_original !== true) {
    errors.push('attested_original must be boolean true');
  }

  // Hospital identity
  if (typeof parsed.hospital_id !== 'string' || parsed.hospital_id.length === 0) {
    errors.push('hospital_id must be a non-empty string');
  } else if (slot && parsed.hospital_id !== slot.id) {
    errors.push(`hospital_id "${parsed.hospital_id}" does not match slot id "${slot.id}"`);
  }

  if (typeof parsed.hospital_name !== 'string' || parsed.hospital_name.trim().length === 0) {
    errors.push('hospital_name must be a non-empty string');
  }

  for (const field of OPTIONAL_TOP_KEYS) {
    const hasField = Object.prototype.hasOwnProperty.call(parsed, field);
    if (hasField) {
      const val = parsed[field];
      if (typeof val !== 'string' || val.trim().length === 0 || /[\r\n]/.test(val)) {
        errors.push(`${field} must be a non-empty single-line string when present`);
      }
    }
    const mustMatchIfSlotDeclares = REQUIRED_SLOT_MATCH_OPTIONAL_KEYS.includes(field) || hasField;
    if (mustMatchIfSlotDeclares && slot && typeof slot[field] === 'string' && slot[field].trim().length > 0) {
      if (parsed[field] !== slot[field]) {
        errors.push(`${field} ${JSON.stringify(parsed[field] ?? null)} does not match slot ${field} ${JSON.stringify(slot[field])}`);
      }
    }
  }

  // Source provenance
  if (typeof parsed.source_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(parsed.source_sha256)) {
    errors.push('source_sha256 must be a 64-character lowercase hex SHA-256 digest');
  }
  if (!Number.isInteger(parsed.source_bytes) || parsed.source_bytes <= 0) {
    errors.push('source_bytes must be a positive integer');
  }
  if (typeof parsed.template_version !== 'string' || !/^[0-9]+\.[0-9]+(\.[0-9]+)?$/.test(parsed.template_version)) {
    errors.push(`template_version "${parsed.template_version}" must be a CMS semver string (e.g. "3.0.0")`);
  }

  if (typeof parsed.source_url !== 'string') {
    errors.push('source_url must be a string');
  } else {
    let u;
    try {
      u = new URL(parsed.source_url);
    } catch {
      errors.push(`source_url is not a valid URL: "${parsed.source_url}"`);
    }
    if (u) {
      if (u.protocol !== 'https:') {
        errors.push(`source_url must use https:, got "${u.protocol}"`);
      }
      const allowedHosts = getAllowedSourceHosts(slot);
      if (allowedHosts.size > 0 && !allowedHosts.has(u.hostname.toLowerCase())) {
        errors.push(
          `source_url host "${u.hostname}" is not in allowed hosts [${[...allowedHosts].join(', ')}] for slot "${slot.id}"`
        );
      }
    }
  }

  // Procedures map & sanity checks
  if (!parsed.procedures || typeof parsed.procedures !== 'object' || Array.isArray(parsed.procedures)) {
    errors.push('procedures must be an object keyed by CPT code');
  } else {
    const actualCodes = Object.keys(parsed.procedures).sort();
    const expectedCodes = [...PROCEDURE_CODES].sort();
    if (JSON.stringify(actualCodes) !== JSON.stringify(expectedCodes)) {
      errors.push(
        `procedures code list mismatch: got [${actualCodes.join(', ')}], expected [${expectedCodes.join(', ')}]`
      );
    }

    let populatedProcedures = 0;
    const allowPartial = Boolean(slot?.allow_partial_procedures && slot?.specialty_scope);

    for (const code of expectedCodes) {
      const p = parsed.procedures[code];
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        errors.push(`procedures[${code}] must be an object`);
        continue;
      }
      const pKeys = Object.keys(p).sort();
      if (JSON.stringify(pKeys) !== JSON.stringify(EXPECTED_PROC_KEYS)) {
        errors.push(`procedures[${code}] keys mismatch: got [${pKeys.join(', ')}]`);
        continue;
      }

      for (const f of ['gross_charge', 'cash_price', 'min_negotiated', 'max_negotiated']) {
        if (!isValidCurrencyOrNull(p[f])) {
          errors.push(`procedures[${code}].${f} must be null or a positive 2-decimal number, got ${JSON.stringify(p[f])}`);
        }
      }
      if (!Number.isInteger(p.payer_rate_count) || p.payer_rate_count < 0) {
        errors.push(`procedures[${code}].payer_rate_count must be a non-negative integer, got ${JSON.stringify(p.payer_rate_count)}`);
      }
      if (p.min_negotiated !== null && p.max_negotiated !== null && p.min_negotiated > p.max_negotiated) {
        errors.push(
          `procedures[${code}] violates min_negotiated <= max_negotiated (${p.min_negotiated} > ${p.max_negotiated})`
        );
      }
      if (p.payer_rate_count > 0 && (p.min_negotiated === null || p.max_negotiated === null)) {
        errors.push(`procedures[${code}] has payer_rate_count=${p.payer_rate_count} but missing min/max negotiated`);
      }
      const allNull =
        p.gross_charge === null &&
        p.cash_price === null &&
        p.min_negotiated === null &&
        p.max_negotiated === null;
      if (allNull) {
        if (!allowPartial) {
          errors.push(`procedures[${code}] has no published price fields at all`);
        }
      } else {
        populatedProcedures++;
      }
    }

    const minPopulated = allowPartial ? Number(slot.min_populated_procedures || 1) : expectedCodes.length;
    if (allowPartial && populatedProcedures < minPopulated) {
      errors.push(
        `specialty slot "${slot.id}" populated only ${populatedProcedures} procedures, expected at least ${minPopulated}`
      );
    }
  }

  // Exact byte-for-byte canonical formatting check (sorted keys, 2-decimal currency)
  if (errors.length === 0) {
    const expectedCanonical = serializeCanonicalPrices(parsed);
    if (text !== expectedCanonical) {
      errors.push('File bytes do not match exact canonical formatting (sorted keys, fixed 2-decimal currency, 2-space indent, trailing LF)');
    }
  }

  return { ok: errors.length === 0, errors };
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--all')) {
    const itemsDir = path.resolve('desk/items');
    const dataDir = path.resolve('data/hospitals');
    const files = fs
      .readdirSync(dataDir)
      .filter((f) => f.endsWith('.json') && f !== 'index.json')
      .sort();
    let failed = 0;
    for (const f of files) {
      const id = f.replace(/\.json$/, '');
      const slotPath = path.join(itemsDir, `${id}.json`);
      const slot = fs.existsSync(slotPath) ? JSON.parse(fs.readFileSync(slotPath, 'utf8')) : null;
      const raw = fs.readFileSync(path.join(dataDir, f));
      const res = validateAtlasItem(raw, slot);
      if (res.ok) {
        console.log(`PASS ${id} (${raw.length} bytes)`);
      } else {
        failed++;
        console.error(`FAIL ${id}:\n  - ${res.errors.join('\n  - ')}`);
      }
    }
    if (files.length === 0) {
      console.error('No hospital JSON files found in data/hospitals/');
      process.exit(1);
    }
    process.exit(failed > 0 ? 1 : 0);
  }

  const filePath = argv[0];
  const slotIdx = argv.indexOf('--slot');
  const slotPath = slotIdx >= 0 ? argv[slotIdx + 1] : null;
  if (!filePath) {
    console.error('Usage: node tools/desk-check/atlas-item.mjs <prices.json> [--slot desk/items/<id>.json] | --all');
    process.exit(1);
  }
  const raw = fs.readFileSync(filePath);
  const slot = slotPath ? JSON.parse(fs.readFileSync(slotPath, 'utf8')) : null;
  const res = validateAtlasItem(raw, slot);
  if (res.ok) {
    console.log(`PASS ${filePath} (${raw.length} bytes)`);
    process.exit(0);
  } else {
    console.error(`FAIL ${filePath}:\n  - ${res.errors.join('\n  - ')}`);
    process.exit(1);
  }
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${fs.realpathSync(process.argv[1])}`).href;
if (isMain) {
  main();
}
