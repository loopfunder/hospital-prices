#!/usr/bin/env node
/**
 * Builds derived atlas artifacts from verified data/hospitals/*.json:
 * - data/all.ndjson
 * - data/index.json
 * - data/hospitals/index.json
 * - datapackage.json (Frictionless Data Package v1)
 * - thumbs/<slug>.svg (one SVG badge card per extracted hospital)
 * - index.html (self-contained standalone Austin Hospital Price Lookup page)
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadCharityCareMap } from './charity-care.mjs';
import { PROCEDURES } from './procedures.mjs';

const charityCareMap = loadCharityCareMap();

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function escapeXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function truncateLabel(text, maxLen) {
  const s = String(text || '');
  return s.length <= maxLen ? s : s.slice(0, maxLen - 1).trimEnd() + '…';
}

function fmtWholeDollar(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return null;
  return '$' + Math.round(Number(v)).toLocaleString('en-US');
}

function wrapTitleLines(text, maxChars = 34) {
  const s = String(text || '').trim();
  if (s.length <= maxChars) return [s];
  // Prefer a clean break on " - " when present
  const dashIdx = s.indexOf(' - ');
  if (dashIdx > 0 && dashIdx <= maxChars + 2 && s.length - (dashIdx + 3) <= maxChars) {
    return [s.slice(0, dashIdx).trim(), s.slice(dashIdx + 3).trim()];
  }
  const words = s.split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxChars || !cur) {
      cur = next;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length <= 2) return lines;
  return [lines[0], truncateLabel(lines.slice(1).join(' '), maxChars)];
}

const THUMB_PROCEDURES = [
  { code: '70551', label: 'Brain MRI' },
  { code: '74177', label: 'CT Abdomen & Pelvis' },
  { code: '99284', label: 'ER Visit (Level 4)' },
  { code: '59409', label: 'Vaginal Delivery' }
];

function formatThumbPriceParts(rec) {
  if (!rec) return { primary: 'Not listed', secondary: '', missing: true };
  const minStr = fmtWholeDollar(rec.min_negotiated);
  const maxStr = fmtWholeDollar(rec.max_negotiated);
  const cashStr = fmtWholeDollar(rec.cash_price);
  const grossStr = fmtWholeDollar(rec.gross_charge);

  if (minStr && maxStr) {
    const range = minStr === maxStr ? minStr : `${minStr} – ${maxStr}`;
    return {
      primary: range,
      secondary: cashStr ? ` (Cash ${cashStr})` : '',
      missing: false
    };
  }
  if (cashStr) {
    return { primary: `Cash ${cashStr}`, secondary: '', missing: false };
  }
  if (grossStr) {
    return { primary: `List ${grossStr}`, secondary: '', missing: false };
  }
  return { primary: 'Not listed', secondary: '', missing: true };
}

function renderThumbSvg(h) {
  const cityVal = h.data.city || h.slot.city || '';
  const stateVal = h.data.state || h.slot.state || 'TX';
  const cityState =
    cityVal && stateVal
      ? `${cityVal}, ${stateVal}`.toUpperCase()
      : 'US METRO';
  const eyebrow = `${cityState} · PUBLISHED HOSPITAL PRICES`;
  const titleLines = wrapTitleLines(h.data.hospital_name, 34);

  const titleMarkup =
    titleLines.length === 1
      ? `  <text x="22" y="64" fill="#ffffff" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="18" font-weight="700">${escapeXml(titleLines[0])}</text>\n`
      : `  <text x="22" y="52" fill="#ffffff" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="16" font-weight="700">${escapeXml(titleLines[0])}</text>\n` +
        `  <text x="22" y="73" fill="#ffffff" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="16" font-weight="700">${escapeXml(titleLines[1])}</text>\n`;

  const rowsMarkup = THUMB_PROCEDURES.map((proc, idx) => {
    const yText = 160 + idx * 36;
    const divider =
      idx > 0
        ? `  <line x1="36" y1="${yText - 23}" x2="444" y2="${yText - 23}" stroke="#eeece6" stroke-width="1"/>\n`
        : '';
    const price = formatThumbPriceParts(h.data.procedures[proc.code]);
    const priceNode = price.missing
      ? `  <text x="444" y="${yText}" text-anchor="end" fill="#7a808d" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="13" font-weight="500">Not listed</text>\n`
      : `  <text x="444" y="${yText}" text-anchor="end" fill="#0f2b38" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="13" font-weight="700">${escapeXml(price.primary)}${
          price.secondary
            ? `<tspan fill="#0f6b64" font-weight="600">${escapeXml(price.secondary)}</tspan>`
            : ''
        }</text>\n`;

    return (
      divider +
      `  <text x="36" y="${yText}" fill="#16181d" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="13.5" font-weight="600">${escapeXml(proc.label)}</text>\n` +
      priceNode
    );
  }).join('');

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 360" width="480" height="360">\n` +
    `  <rect width="480" height="360" fill="#faf9f6"/>\n` +
    `  <rect width="480" height="86" fill="#0f2b38"/>\n` +
    `  <text x="22" y="27" fill="#8ed6ce" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="11" font-weight="700" letter-spacing="0.6">${escapeXml(eyebrow)}</text>\n` +
    titleMarkup +
    `  <rect x="20" y="100" width="440" height="196" rx="10" fill="#ffffff" stroke="#dfddd6" stroke-width="1.5"/>\n` +
    `  <text x="36" y="122" fill="#6b7280" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="10.5" font-weight="700" letter-spacing="0.5">COMMON PROCEDURE</text>\n` +
    `  <text x="444" y="122" text-anchor="end" fill="#6b7280" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="10.5" font-weight="700" letter-spacing="0.5">INSURANCE RANGE &amp; CASH</text>\n` +
    `  <line x1="36" y1="132" x2="444" y2="132" stroke="#dfddd6" stroke-width="1"/>\n` +
    rowsMarkup +
    `  <rect x="20" y="310" width="440" height="34" rx="7" fill="#f6f3e8" stroke="#d6c89a" stroke-width="1"/>\n` +
    `  <text x="240" y="331" text-anchor="middle" fill="#4a3d14" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="11.5" font-weight="600">Published by the hospital; not a bill, quote or estimate.</text>\n` +
    `</svg>\n`
  );
}

const itemsDir = path.resolve('desk/items');
const dataDir = path.resolve('data/hospitals');
const thumbsDir = path.resolve('thumbs');

fs.mkdirSync(thumbsDir, { recursive: true });

const slotFiles = fs.readdirSync(itemsDir).filter((f) => f.endsWith('.json')).sort();
const allSlots = slotFiles.map((f) => JSON.parse(fs.readFileSync(path.join(itemsDir, f), 'utf8')));
const slotsById = new Map(allSlots.map((s) => [s.id, s]));

const hospitalFiles = fs
  .readdirSync(dataDir)
  .filter((f) => f.endsWith('.json') && f !== 'index.json')
  .sort();

// Date (UTC, YYYY-MM-DD) of the last commit that changed a record file. This is
// the date the extracted record entered or last changed in the atlas. Records
// carry no timestamps of their own (byte-determinism), so git is the source.
function recordDateFor(relFile) {
  try {
    const out = execFileSync(
      'git',
      ['log', '-1', '--format=%cd', '--date=format-local:%Y-%m-%d', '--', relFile],
      { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(out) ? out : '';
  } catch {
    return '';
  }
}

const hospitals = hospitalFiles
  .map((f) => {
    const raw = fs.readFileSync(path.join(dataDir, f));
    const data = JSON.parse(raw.toString('utf8'));
    const slot = slotsById.get(data.hospital_id) || {};
    return {
      file: `data/hospitals/${f}`,
      record_date: recordDateFor(`data/hospitals/${f}`),
      bytes: raw.length,
      sha256: sha256(raw),
      slot,
      data
    };
  })
  // Strictly alphabetical by hospital_name (never ranked by price)
  .sort((a, b) => a.data.hospital_name.localeCompare(b.data.hospital_name, 'en'));

const extractedIds = new Set(hospitals.map((h) => h.data.hospital_id));

// 1. Write data/all.ndjson (one compact JSON line per hospital, alphabetical by hospital_id)
const ndjsonLines = [...hospitals]
  .sort((a, b) => a.data.hospital_id.localeCompare(b.data.hospital_id, 'en'))
  .map((h) => JSON.stringify(h.data));
const ndjsonContent = ndjsonLines.join('\n') + '\n';
fs.writeFileSync(path.resolve('data/all.ndjson'), ndjsonContent, 'utf8');

// 2. Write data/index.json and mirror to data/hospitals/index.json (zero 404 probes)
const indexPayload = {
  project: 'hospital-prices',
  licence: 'CC0-1.0',
  region: 'United States (Top 10 US Metros + Texas)',
  metro: 'Top 10 US Metros (NYC, LA, Chicago, Dallas–Fort Worth, Houston, Philadelphia, Phoenix, Atlanta, Boston, Seattle, San Francisco Bay Area) & Texas',
  items: [...hospitals]
    .sort((a, b) => a.data.hospital_name.localeCompare(b.data.hospital_name, 'en'))
    .map((h) => ({
      id: h.data.hospital_id,
      hospital_name: h.data.hospital_name,
      city: h.data.city || h.slot.city || null,
      state: h.data.state || h.slot.state || 'TX',
      metro: h.data.metro || h.slot.metro || null,
      address: h.data.address || h.slot.address || null,
      path: h.file,
      source_url: h.data.source_url,
      source_sha256: h.data.source_sha256,
      template_version: h.data.template_version,
      adapter: h.slot.adapter || null,
      licence: h.data.licence
    }))
};
const indexJson = JSON.stringify(indexPayload, null, 2) + '\n';
fs.writeFileSync(path.resolve('data/index.json'), indexJson, 'utf8');
fs.writeFileSync(path.resolve('data/hospitals/index.json'), indexJson, 'utf8');

// 3. Write thumbs/<slug>.svg for every extracted hospital
for (const h of hospitals) {
  fs.writeFileSync(path.join(thumbsDir, `${h.data.hospital_id}.svg`), renderThumbSvg(h), 'utf8');
}

// 4. Write Frictionless datapackage.json
const datapackage = {
  profile: 'data-package',
  name: 'us-hospital-prices',
  title: 'US Hospital Price Atlas',
  description:
    'Canonical, byte-deterministic extractions of 10 common hospital CPT procedures from official CMS 45 CFR Part 180 hospital Machine-Readable Files (MRFs) across the Top 10 US Metros and Texas. Published by each hospital; not a bill, quote or estimate of what you pay.',
  version: '0.4.0',
  licenses: [
    {
      name: 'CC0-1.0',
      title: 'Creative Commons Zero v1.0 Universal',
      path: 'https://creativecommons.org/publicdomain/zero/1.0/'
    }
  ],
  sources: hospitals.map((h) => ({
    title: h.data.hospital_name,
    path: h.data.source_url,
    hash: `sha256:${h.data.source_sha256}`,
    bytes: h.data.source_bytes
  })),
  resources: [
    {
      name: 'all-hospitals-ndjson',
      path: 'data/all.ndjson',
      format: 'ndjson',
      mediatype: 'application/x-ndjson',
      encoding: 'utf-8',
      bytes: Buffer.byteLength(ndjsonContent, 'utf8'),
      hash: `sha256:${sha256(Buffer.from(ndjsonContent, 'utf8'))}`,
      description: 'Combined newline-delimited JSON containing one canonical hospital record per line.'
    },
    ...hospitals.map((h) => ({
      name: h.data.hospital_id,
      title: h.data.hospital_name,
      path: h.file,
      format: 'json',
      mediatype: 'application/json',
      encoding: 'utf-8',
      bytes: h.bytes,
      hash: `sha256:${h.sha256}`,
      schema: {
        fields: [
          { name: 'hospital_id', type: 'string', description: 'Stable slot identifier.' },
          { name: 'hospital_name', type: 'string', description: 'Hospital facility name.' },
          { name: 'city', type: 'string', description: 'City where the hospital facility is located.' },
          { name: 'state', type: 'string', description: 'Two-letter US state abbreviation of the hospital facility.' },
          { name: 'metro', type: 'string', description: 'US metropolitan statistical area (MSA) of the hospital facility.' },
          { name: 'address', type: 'string', description: 'Street address of the hospital facility.' },
          { name: 'source_url', type: 'string', format: 'uri', description: 'Direct HTTPS URL to the hospital official CMS MRF.' },
          { name: 'source_sha256', type: 'string', description: 'Lowercase hex SHA-256 of the exact raw bytes fetched from source_url.' },
          { name: 'source_bytes', type: 'integer', description: 'Exact byte length of the raw MRF downloaded from source_url.' },
          { name: 'template_version', type: 'string', description: 'CMS standard template version declared in the MRF (e.g. 3.0.0).' },
          { name: 'licence', type: 'string', description: 'CC0-1.0 public domain dedication for the extracted JSON.' },
          { name: 'attested_original', type: 'boolean', description: 'Contributor attestation that the submission was independently generated.' },
          { name: 'procedures', type: 'object', description: 'Map keyed by the 10 canonical CPT codes, each with gross_charge, cash_price, min_negotiated, max_negotiated, payer_rate_count.' }
        ]
      }
    }))
  ]
};
fs.writeFileSync(path.resolve('datapackage.json'), JSON.stringify(datapackage, null, 2) + '\n', 'utf8');

// 5. Build self-contained index.html with all real Texas hospital data embedded
const nonExtractedSlots = allSlots
  .filter((s) => !extractedIds.has(s.id))
  .sort((a, b) => a.hospital_name.localeCompare(b.hospital_name, 'en'));

const embeddedPayload = {
  metro: 'Top 10 US Metros & Texas',
  notice: 'Published by the hospital; not a bill, quote or estimate of what you pay.',
  corrections_contact: 'corrections@loopfunder.com',
  procedures: PROCEDURES,
  charity_care: Object.fromEntries(charityCareMap.entries()),
  hospitals: hospitals.map((h) => ({
    ...h.data,
    address: h.data.address || h.slot.address || '',
    city: h.data.city || h.slot.city || '',
    state: h.data.state || h.slot.state || 'TX',
    metro: h.data.metro || h.slot.metro || '',
    health_system: h.slot.health_system || '',
    registered_domain: h.slot.registered_domain || '',
    mrf_host: h.slot.mrf_host || '',
    mrf_host_verified_via: h.slot.mrf_host_verified_via || '',
    source_page_url: h.slot.source_page_url || '',
    cms_hpt_url: h.slot.cms_hpt_url || '',
    adapter: h.slot.adapter || null,
    adapter_notes: h.slot.adapter_notes || '',
    specialty_scope: h.slot.specialty_scope || '',
    canonical_sha256: h.sha256,
    canonical_bytes: h.bytes,
    record_date: h.record_date
  })),
  non_extracted: nonExtractedSlots.map((s) => ({
    id: s.id,
    hospital_name: s.hospital_name,
    address: s.address || '',
    city: s.city || '',
    metro: s.metro || '',
    registered_domain: s.registered_domain || '',
    mrf_host: s.mrf_host || '',
    expected_format: s.expected_format || '',
    status: s.status,
    adapter: s.adapter || null,
    status_reason:
      s.status_reason ||
      s.needs_adapter_reason ||
      (s.status === 'open'
        ? 'Verified live official MRF — open for contributors on Loopfunder Help Build.'
        : 'Deviates from CMS standard template.')
  }))
};

// Safe JSON embedding in <script> and inline URL state helper
const safeJson = JSON.stringify(embeddedPayload).replace(/</g, '\\u003c');
const atlasStateSource = fs
  .readFileSync(path.resolve('tools/atlas-state.mjs'), 'utf8')
  .replace(/^export\s+/gm, '');
const billFighterSource = fs
  .readFileSync(path.resolve('tools/bill-fighter.mjs'), 'utf8')
  .replace(/^export\s+/gm, '');

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="referrer" content="no-referrer" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>US Hospital Price Atlas — Compare Real Published Hospital Prices</title>
  <link rel="icon" href="./favicon.svg" type="image/svg+xml" />
  <link rel="canonical" href="https://loopfunder.github.io/hospital-prices/" />
  <meta name="description" content="Compare published cash and insurance-negotiated hospital prices across ${hospitals.length} verified hospitals in the Top 10 US Metros and Texas for 10 common procedures — listed alphabetically with direct links to each hospital's official price file." />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="Loopfunder" />
  <meta property="og:url" content="https://loopfunder.github.io/hospital-prices/" />
  <meta property="og:title" content="Compare Real Hospital Prices Across Top 10 US Metros" />
  <meta property="og:description" content="${hospitals.length} verified hospitals across the Top 10 US Metros and Texas listed alphabetically with real published cash and insurance-negotiated prices and direct links to each hospital's official price file." />
  <meta property="og:image" content="https://loopfunder.github.io/hospital-prices/shots/world.jpg" />
  <meta property="og:image:width" content="1600" />
  <meta property="og:image:height" content="1000" />
  <meta property="og:image:alt" content="Compare Real Hospital Prices Across Top 10 US Metros — real published price ranges across ${hospitals.length} US hospitals." />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="Compare Real Hospital Prices Across Top 10 US Metros" />
  <meta name="twitter:description" content="${hospitals.length} verified hospitals across the Top 10 US Metros and Texas listed alphabetically with real published cash and insurance-negotiated prices and direct links to each hospital's official price file." />
  <meta name="twitter:image" content="https://loopfunder.github.io/hospital-prices/shots/world.jpg" />
  <style>
    :root {
      --bg: #faf9f6;
      --surface: #ffffff;
      --surface-muted: #f3f2ee;
      --ink: #16181d;
      --ink-muted: #525866;
      --border: #dfddd6;
      --accent: #0f6b64;
      --accent-soft: #e7f3f2;
      --warn-bg: #fdf2ec;
      --warn-border: #e7bda8;
      --warn-ink: #7a2e12;
      --notice-bg: #f6f3e8;
      --notice-border: #d6c89a;
      --notice-ink: #4a3d14;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }
    * { box-sizing: border-box; }
    html, body {
      max-width: 100%;
      overflow-x: hidden;
    }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--ink);
      font-family: var(--sans);
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    header {
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      padding: 24px 20px 20px;
    }
    .wrap {
      max-width: 1020px;
      margin: 0 auto;
      min-width: 0;
    }
    .eyebrow {
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--accent);
      margin-bottom: 6px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 28px;
      line-height: 1.2;
      letter-spacing: -0.015em;
    }
    .subtitle {
      margin: 0;
      color: var(--ink-muted);
      font-size: 15px;
      max-width: 760px;
    }
    .notice-banner {
      margin-top: 16px;
      padding: 12px 16px;
      background: var(--notice-bg);
      border: 1px solid var(--notice-border);
      border-radius: 8px;
      color: var(--notice-ink);
      font-size: 14px;
      font-weight: 600;
    }
    main {
      padding: 24px 20px 48px;
    }
    .tabs {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      margin-bottom: 20px;
    }
    .tab-btn {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--ink);
      padding: 9px 15px;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
    }
    .tab-btn[aria-selected="true"] {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
    }
    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 20px;
      margin-bottom: 20px;
      min-width: 0;
    }
    .controls {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 16px;
      margin-bottom: 20px;
    }
    label {
      display: block;
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--ink-muted);
      margin-bottom: 6px;
    }
    select {
      width: 100%;
      max-width: 100%;
      padding: 10px 12px;
      font-size: 15px;
      font-family: var(--sans);
      color: var(--ink);
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 8px;
    }
    .proc-summary {
      padding: 12px 14px;
      background: var(--surface-muted);
      border-radius: 8px;
      margin-bottom: 18px;
      font-size: 14px;
    }
    .proc-summary strong { color: var(--ink); }
    .proc-code {
      display: inline-block;
      font-family: var(--mono);
      font-size: 12px;
      background: var(--accent-soft);
      color: var(--accent);
      padding: 2px 7px;
      border-radius: 5px;
      margin-right: 6px;
      font-weight: 600;
    }
    .metrics {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 12px;
      margin-bottom: 16px;
    }
    .metric {
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px;
      background: var(--bg);
    }
    .metric-label {
      font-size: 12px;
      color: var(--ink-muted);
      margin-bottom: 6px;
    }
    .metric-value {
      font-size: 22px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      letter-spacing: -0.01em;
    }
    .metric-source {
      margin-top: 8px;
      font-size: 11.5px;
      line-height: 1.4;
      color: var(--ink-muted);
    }
    .metric-source a { color: var(--accent); }
    .row-date {
      margin-top: 4px;
      font-size: 12px;
      color: var(--ink-muted);
      white-space: nowrap;
    }
    .link-notice {
      margin: 0 0 16px;
      padding: 10px 14px;
      border: 1px solid var(--border);
      border-left: 3px solid var(--ink-muted);
      border-radius: 8px;
      background: var(--surface);
      color: var(--ink);
      font-size: 14px;
    }
    .link-notice.hidden { display: none; }
    h1.describes { font-size: 26px; line-height: 1.25; }
    .row-source-narrow { display: none; }
    .eyebrow a { color: inherit; text-decoration: underline; }
    .metric-value.missing {
      font-size: 14px;
      font-weight: 500;
      color: var(--ink-muted);
    }
    .inline-notice {
      font-size: 13px;
      color: var(--notice-ink);
      background: var(--notice-bg);
      border-left: 3px solid var(--notice-border);
      padding: 8px 12px;
      border-radius: 4px;
      margin: 12px 0 18px;
    }
    .provenance {
      border-top: 1px solid var(--border);
      padding-top: 16px;
      font-size: 13px;
      color: var(--ink-muted);
      display: grid;
      gap: 6px;
      min-width: 0;
    }
    .provenance a {
      color: var(--accent);
      word-break: break-all;
    }
    .hash {
      font-family: var(--mono);
      font-size: 12px;
      background: var(--surface-muted);
      padding: 2px 6px;
      border-radius: 4px;
      color: var(--ink);
      word-break: break-all;
    }
    .table-scroll {
      width: 100%;
      max-width: 100%;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 14px;
    }
    th, td {
      text-align: left;
      padding: 11px 10px;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
    }
    th {
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--ink-muted);
      background: var(--surface-muted);
    }
    td.num, th.num {
      text-align: right;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .pill {
      display: inline-block;
      font-size: 12px;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface-muted);
      color: var(--ink-muted);
      font-weight: 500;
      white-space: nowrap;
    }
    .pill.ready {
      background: var(--accent-soft);
      border-color: #b7dbd7;
      color: var(--accent);
    }
    .pill.open {
      background: #fef8e7;
      border-color: #e6c675;
      color: #7c5206;
    }
    .pill.blocked {
      background: var(--warn-bg);
      border-color: var(--warn-border);
      color: var(--warn-ink);
    }
    .note-box {
      font-size: 13px;
      color: var(--ink-muted);
      background: var(--surface-muted);
      padding: 14px 16px;
      border-radius: 8px;
      margin-top: 16px;
    }
    footer {
      border-top: 1px solid var(--border);
      padding: 20px;
      font-size: 13px;
      color: var(--ink-muted);
    }
    footer .wrap {
      display: grid;
      gap: 10px;
    }
    footer a { color: var(--accent); }
    .hidden { display: none; }
    .toolbar-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 20px;
    }
    .toolbar-row .tabs {
      margin-bottom: 0;
    }
    .share-bar {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .btn-secondary {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--ink);
      padding: 8px 13px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-secondary:hover {
      border-color: var(--accent);
      color: var(--accent);
    }
    .btn-primary {
      appearance: none;
      border: 1px solid var(--accent);
      background: var(--accent);
      color: #ffffff;
      padding: 8px 14px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .btn-primary:hover {
      background: #0c5852;
      border-color: #0c5852;
    }
    .btn-secondary {
      text-decoration: none;
      display: inline-flex;
      align-items: center;
    }
    .chart-card-box {
      border: 1px solid var(--border);
      background: #faf6ee;
      border-radius: 12px;
      padding: 16px 18px;
      margin-bottom: 18px;
    }
    .chart-card-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }
    .chart-card-title-group {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .chart-card-title {
      font-size: 15px;
      font-weight: 700;
      color: var(--ink);
    }
    .chart-spread-pill {
      display: inline-flex;
      align-items: center;
      background: #151513;
      color: #f59e0b;
      font-size: 12px;
      font-weight: 700;
      padding: 3px 9px;
      border-radius: 999px;
      font-variant-numeric: tabular-nums;
    }
    .chart-card-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .chart-metric-select {
      width: auto;
      min-width: 150px;
      padding: 7px 10px;
      font-size: 13px;
      font-weight: 600;
    }
    .chart-bars {
      display: grid;
      gap: 10px;
      background: #fffdf9;
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .chart-row {
      display: grid;
      grid-template-columns: minmax(150px, 240px) 1fr auto;
      align-items: center;
      gap: 12px;
    }
    .chart-hosp {
      font-size: 13px;
      font-weight: 600;
      color: var(--ink);
      line-height: 1.25;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .chart-hosp-sub {
      font-size: 11px;
      font-weight: 400;
      color: var(--ink-muted);
    }
    .chart-track {
      height: 18px;
      background: #ece5d8;
      border-radius: 5px;
      overflow: hidden;
    }
    .chart-fill {
      height: 100%;
      border-radius: 5px;
      min-width: 8px;
      transition: width 0.2s ease;
    }
    .chart-val {
      font-size: 14px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      text-align: right;
      min-width: 78px;
    }
    .chart-val-tag {
      display: block;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.05em;
      text-transform: uppercase;
    }
    .chart-card-foot {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      margin-top: 10px;
      font-size: 12px;
      color: var(--ink-muted);
    }
    .chart-status {
      color: var(--accent);
      font-weight: 600;
    }
    @media (max-width: 600px) {
      .chart-row {
        grid-template-columns: 1fr auto;
        gap: 6px 10px;
      }
      .chart-track {
        grid-column: 1 / -1;
        order: 3;
      }
    }
    .share-status {
      font-size: 13px;
      color: var(--accent);
      min-height: 18px;
    }
    .picker-box {
      border: 1px solid var(--border);
      background: var(--bg);
      border-radius: 10px;
      padding: 12px 14px;
      margin-bottom: 18px;
    }
    .picker-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 10px;
    }
    .picker-summary {
      font-size: 13px;
      color: var(--ink-muted);
      font-weight: 500;
    }
    .picker-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
      gap: 6px 12px;
      max-height: 210px;
      overflow-y: auto;
      padding-right: 4px;
    }
    .picker-chip {
      display: flex;
      align-items: flex-start;
      gap: 7px;
      font-size: 13px;
      font-weight: 400;
      text-transform: none;
      letter-spacing: normal;
      color: var(--ink);
      margin: 0;
      cursor: pointer;
      padding: 4px 6px;
      border-radius: 6px;
    }
    .picker-chip:hover {
      background: var(--surface);
    }
    .picker-chip input {
      margin-top: 3px;
      accent-color: var(--accent);
    }
    .picker-city {
      color: var(--ink-muted);
      font-size: 12px;
    }
    /* Free Bill-Fighter UI */
    .hero-actions {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      margin-top: 14px;
    }
    .bf-cta-btn {
      appearance: none;
      border: 1px solid var(--accent);
      background: var(--accent);
      color: #ffffff;
      padding: 10px 16px;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 600;
      font-family: var(--sans);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      text-decoration: none;
    }
    .bf-cta-btn:hover { filter: brightness(1.06); }
    .bf-cta-meta {
      font-size: 13px;
      color: var(--ink-muted);
    }
    .bf-inline-btn {
      appearance: none;
      margin-top: 6px;
      padding: 4px 9px;
      font-size: 12px;
      font-weight: 600;
      font-family: var(--sans);
      border: 1px solid var(--border);
      background: var(--surface-muted);
      color: var(--accent);
      border-radius: 6px;
      cursor: pointer;
      display: inline-block;
    }
    .bf-inline-btn:hover {
      border-color: var(--accent);
      background: var(--surface);
    }
    .single-charity-banner {
      margin-top: 16px;
      padding: 14px 16px;
      border: 1px solid var(--border);
      background: var(--surface-muted);
      border-radius: 10px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 14px;
      flex-wrap: wrap;
      font-size: 13px;
    }
    .single-charity-banner .sc-info {
      flex: 1 1 320px;
      min-width: 0;
    }
    .single-charity-banner .sc-title {
      font-weight: 600;
      font-size: 14px;
      color: var(--ink);
      margin-bottom: 4px;
    }
    :focus-visible { outline: 3px solid #14699d; outline-offset: 4px; }
    #view-bill-fighter [tabindex="-1"] { scroll-margin-top: 16px; }
    .bill-active header .hero-actions, .bill-active header .subtitle { display: none; }
    .bill-active header { padding-block: 14px; }
    .bill-active header .notice-banner { margin-top: 10px; }
    .bill-active main { padding-top: 14px; }
    .bf-toolbar, .bf-toolbar nav {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
    }
    .bf-toolbar { justify-content: space-between; margin-bottom: 16px; }
    .bf-toolbar nav button {
      background: var(--surface-muted);
      border: 1px solid var(--border);
      color: var(--ink);
      cursor: pointer;
      padding: 8px 12px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
    }
    .bf-toolbar nav button:hover { border-color: var(--accent); }
    .bf-privacy { font-size: 13px; line-height: 1.5; color: var(--ink-muted); margin: 8px 0 12px; }
    #bf-clear-status:not(:empty) { font-weight: 650; color: var(--ink); }
    .bf-check-item.bf-choice { margin: 12px 0; align-items: center; min-height: 44px; }
    .bf-check-item.bf-choice input { width: 18px; height: 18px; flex-shrink: 0; margin: 0; }
    .bf-item { font-size: 14px; font-weight: 650; color: var(--accent); margin: 0 0 8px; }
    .bf-delta { font-size: 12px; padding-top: 3px; }
    .bf-disclaimer {
      padding: 11px 14px;
      border-radius: 8px;
      background: var(--notice-bg);
      border: 1px solid var(--notice-border);
      color: var(--notice-ink);
      font-size: 13px;
      font-weight: 600;
      margin-bottom: 18px;
    }
    .bf-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 18px;
      margin-bottom: 18px;
    }
    .bf-card {
      border: 1px solid var(--border);
      background: var(--bg);
      border-radius: 10px;
      padding: 16px;
      min-width: 0;
    }
    .bf-card h2, .bf-card-full h2 {
      margin: 0 0 6px;
      font-size: 16px;
      color: var(--ink);
    }
    .bf-card p.bf-sub, .bf-card-full p.bf-sub {
      margin: 0 0 12px;
      font-size: 13px;
      color: var(--ink-muted);
    }
    .bf-card-full {
      border: 1px solid var(--border);
      background: var(--bg);
      border-radius: 10px;
      padding: 16px;
      margin-bottom: 18px;
      min-width: 0;
    }
    .bf-form-row {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      align-items: end;
      gap: 12px;
      margin-bottom: 12px;
    }
    .bf-form-row > * { min-width: 0; }
    .bf-input {
      width: 100%;
      max-width: 100%;
      box-sizing: border-box;
      padding: 9px 11px;
      font-size: 14px;
      font-family: var(--sans);
      color: var(--ink);
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
    }
    .bf-pill {
      display: inline-block;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 8px;
    }
    .bf-pill-free { background: #dcfce7; color: #166534; border: 1px solid #86efac; }
    .bf-pill-discount { background: #e0f2fe; color: #075985; border: 1px solid #7dd3fc; }
    .bf-pill-warn { background: #fef3c7; color: #92400e; border: 1px solid #fcd34d; }
    .bf-pill-neutral { background: var(--surface-muted); color: var(--ink); border: 1px solid var(--border); }
    .bf-result-box {
      border-top: 1px solid var(--border);
      padding-top: 12px;
      margin-top: 10px;
      font-size: 13px;
      line-height: 1.5;
    }
    .bf-result-box { overflow-wrap: anywhere; }
    .bf-result-box details { border-top: 1px solid var(--border); }
    .bf-result-box summary { cursor: pointer; font-weight: 650; padding: 12px 0; }
    .bf-result-box details ul { padding-left: 18px; }
    .bf-result-box details li { margin-bottom: 7px; }
    .bf-source-links { display: flex; flex-wrap: wrap; gap: 6px 15px; }
    .bf-source-links a, .bf-date a {
      display: inline-flex;
      min-height: 30px;
      align-items: center;
      color: var(--accent);
      font-size: 13px;
      font-weight: 600;
      text-underline-offset: 3px;
    }
    .bf-date { margin: 6px 0 10px; font-size: 12px; color: var(--ink-muted); }
    .bf-audit-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      margin: 10px 0;
    }
    .bf-mini-metric {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 10px;
    }
    .bf-mini-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--ink-muted);
      font-weight: 600;
    }
    .bf-mini-val {
      font-size: 15px;
      font-weight: 700;
      font-family: var(--mono);
      margin-top: 2px;
    }
    .bf-path { padding: 6px 0 0; min-width: 0; margin: 10px 0; border: 0; }
    .bf-path[hidden] { display: none; }
    .bf-path legend { padding: 0; font-weight: 650; font-size: 14px; }
    .bf-path .bf-check-item { min-height: 36px; align-items: center; padding: 5px 0; }
    .bf-path .bf-check-item input { width: 18px; height: 18px; margin: 0; flex-shrink: 0; }
    #bf-estimate-fields .bf-form-row { grid-template-columns: repeat(auto-fit, minmax(min(100%, 175px), 1fr)); }
    .bf-check-list {
      display: grid;
      gap: 8px;
      margin-bottom: 12px;
    }
    .bf-check-item {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      font-size: 13px;
      font-weight: 500;
      text-transform: none;
      letter-spacing: normal;
      color: var(--ink);
      margin: 0;
      cursor: pointer;
    }
    .bf-check-item input {
      margin-top: 3px;
      accent-color: var(--accent);
    }
    .bf-packet-output {
      width: 100%;
      max-width: 100%;
      box-sizing: border-box;
      min-height: 290px;
      padding: 14px;
      font-family: var(--sans);
      font-size: 14px;
      line-height: 1.55;
      color: var(--ink);
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      resize: vertical;
    }
    .bf-packet-actions {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      margin: 10px 0;
    }
    .bf-help-banner {
      border: 1px dashed var(--border);
      background: var(--surface-muted);
      border-radius: 10px;
      padding: 14px 16px;
      font-size: 13px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .bf-help-links {
      display: flex;
      gap: 12px;
      flex-wrap: wrap;
    }
    .bf-help-links a {
      color: var(--accent);
      font-weight: 600;
    }
    @media (max-width: 820px) {
      .bf-grid { grid-template-columns: 1fr; }
      .bf-input, #view-bill-fighter select { font-size: 16px; min-height: 44px; }
      .bf-toolbar nav { flex: 1 1 100%; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .bf-toolbar button, .bf-packet-actions button { min-height: 44px; }
      .bf-toolbar > button { width: 100%; }
      .bf-packet-output { font-size: 14px; }
      #view-bill-fighter .controls { grid-template-columns: 1fr; }
      #view-bill-fighter .controls > * { min-width: 0; }
    }
    @media (max-width: 600px) {
      header { padding: 18px 14px 16px; }
      .bill-active .toolbar-row { margin-bottom: 12px; }
      .bill-active .tabs { display: grid; width: 100%; grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .bill-active .tab-btn { font-size: 13px; min-height: 44px; padding: 6px; }
      .bill-active .share-bar button { min-height: 42px; }
      .bill-active .eyebrow .atlas-scope { display: none; }
      main { padding: 16px 14px 36px; }
      .panel { padding: 14px; }
      h1 { font-size: 23px; }
      h1.describes { font-size: 19px; }
      .bf-cta-btn { width: 100%; justify-content: center; }
      .row-source-narrow {
        display: block;
        margin-top: 6px;
        font-size: 12px;
        color: var(--ink-muted);
        font-weight: 400;
      }
      .row-source-narrow a { color: var(--accent); }
      th, td { padding: 9px 8px; font-size: 13px; }
    }
    @media (max-width: 355px) {
      .bf-audit-grid { grid-template-columns: 1fr; }
    }
  </style>
  <link rel="stylesheet" href="./shots/studio/theme.css">
</head>
<body>
  <nav class="lf-nav" aria-label="Loopfunder">
  <div class="lf-inner">
    <a class="lf-brand" href="https://loopfunder.com/"><svg aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44" fill="none">
  <rect width="44" height="44" rx="13" fill="#114a3b"/>
  <g transform="rotate(-29 22 22)" stroke="#f9f7ef" stroke-width="3.5" stroke-linecap="round">
    <path d="M22 22c-3-5-5-8-9-8a8 8 0 0 0 0 16c4.5 0 6.3-3.7 9-8s5-8 9-8a8 8 0 0 1 0 16c-2.4 0-4.3-1.1-5.8-3.2"/>
    <circle cx="31" cy="22" r="2.4" stroke="none" fill="#ffd56b"/>
  </g>
</svg>Loopfunder</a>
    <a class="lf-browse" href="https://loopfunder.com/help-build">All projects</a>
    <a class="lf-board" href="https://loopfunder.com/help-build/hospital-prices">Project board <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 13 13 3M4 3h9v9"/></svg></a>
  </div>
</nav>
  <header>
    <div class="atlas-splash"><div class="wrap"><div class="atlas-intro"><div class="eyebrow"><a href="./">US Hospital Price Atlas</a><span class="atlas-scope"> · 45 CFR Part 180 · Top 10 US Metros &amp; Texas (${hospitals.length} Hospitals)</span> · <a href="https://loopfunder.com/help-build/hospital-prices">Contribute ↗</a></div>
      <h1 id="page-heading">US Hospital Price Atlas</h1>
      <p class="subtitle">Compare cash and insurance-negotiated prices for 10 common procedures at ${hospitals.length} hospitals. Each price links to its source file.</p>
      <div class="notice-banner" role="note">
        Published by the hospital; not a bill, quote or estimate of what you pay.
      </div>
      <div class="hero-actions">
        <button type="button" id="header-bf-cta" class="bf-cta-btn">Check a bill or find assistance →</button>
        <span class="bf-cta-meta">Your entries stay in this browser.</span>
      </div></div></div></div>
  </header>

  <main>
    <div class="wrap">
      <div id="link-notice" class="link-notice hidden" role="status"></div>
      <div class="toolbar-row">
        <div class="tabs" role="tablist" aria-label="Lookup views">
          <button class="tab-btn" role="tab" id="tab-single" aria-selected="true" aria-controls="view-single">
            Hospital lookup
          </button>
          <button class="tab-btn" role="tab" id="tab-compare" aria-selected="false" aria-controls="view-compare">
            Compare hospitals
          </button>
          <button class="tab-btn" role="tab" id="tab-coverage" aria-selected="false" aria-controls="view-coverage">
            Coverage &amp; sources
          </button>
          <button class="tab-btn" role="tab" id="tab-bill-fighter" aria-selected="false" aria-controls="view-bill-fighter">
            Bill Fighter
          </button>
        </div>
        <div class="share-bar">
          <button type="button" id="copy-share-link" class="btn-secondary">Copy link to this comparison</button>
          <button type="button" id="share-native" class="btn-secondary hidden">Share…</button>
          <span id="share-status" class="share-status" aria-live="polite"></span>
        </div>
      </div>

      <!-- VIEW 1: Single hospital + procedure -->
      <section id="view-single" class="panel" role="tabpanel" aria-labelledby="tab-single">
        <div class="controls">
          <div>
            <label for="hospital-select">Hospital (alphabetical)</label>
            <select id="hospital-select"></select>
          </div>
          <div>
            <label for="procedure-select">Procedure (10 common CPT codes)</label>
            <select id="procedure-select"></select>
          </div>
        </div>

        <div id="single-proc-summary" class="proc-summary"></div>

        <div id="single-metrics" class="metrics"></div>

        <div class="inline-notice">
          Published by the hospital; not a bill, quote or estimate of what you pay.
          Actual patient responsibility depends on your insurance benefits, deductible, coinsurance, facility vs. physician billing, and clinical circumstances.
          “Record dated” is the day (UTC) this hospital's extracted record was last added or changed in the atlas; the hospital's own file may carry a different date.
        </div>

        <div id="single-charity-cta" class="single-charity-banner"></div>

        <div id="single-provenance" class="provenance"></div>
      </section>

      <!-- VIEW 2: Alphabetical side-by-side by procedure -->
      <section id="view-compare" class="panel hidden" role="tabpanel" aria-labelledby="tab-compare">
        <div class="controls">
          <div>
            <label for="compare-procedure-select">Procedure (10 common CPT codes)</label>
            <select id="compare-procedure-select"></select>
          </div>
          <div>
            <label for="compare-metro-select">Metro filter</label>
            <select id="compare-metro-select"></select>
          </div>
          <div>
            <label for="compare-city-select">City filter</label>
            <select id="compare-city-select"></select>
          </div>
        </div>

        <div class="picker-box">
          <div class="picker-header">
            <span id="compare-filter-summary" class="picker-summary"></span>
            <button type="button" id="compare-clear-btn" class="btn-secondary">Clear filter</button>
          </div>
          <div id="compare-hospital-picker" class="picker-grid" role="group" aria-label="Filter hospitals to compare"></div>
        </div>

        <div id="compare-proc-summary" class="proc-summary"></div>

        <div id="compare-chart-box" class="chart-card-box">
          <div class="chart-card-head">
            <div class="chart-card-title-group">
              <span class="chart-card-title">Price Comparison Chart</span>
              <span id="compare-chart-spread" class="chart-spread-pill hidden"></span>
            </div>
            <div class="chart-card-actions">
              <select id="compare-chart-metric" class="chart-metric-select" aria-label="Chart price metric">
                <option value="cash">Cash Price</option>
                <option value="gross">Gross Charge</option>
                <option value="max">Max Negotiated</option>
                <option value="min">Min Negotiated</option>
              </select>
              <button type="button" id="save-compare-chart" class="btn-primary">Save comparison chart PNG</button>
              <a id="open-compare-card-link" class="btn-secondary" href="https://loopfunder.com/help-build/hospital-prices/compare" target="_blank" rel="noopener noreferrer">Share OG card ↗</a>
            </div>
          </div>
          <div id="compare-chart-bars" class="chart-bars"></div>
          <div class="chart-card-foot">
            <span id="compare-chart-caption">Visual summary sorted high to low · Exact table below stays strictly A–Z</span>
            <span id="compare-chart-status" class="chart-status" aria-live="polite"></span>
          </div>
        </div>

        <div class="inline-notice">
          Published by the hospital; not a bill, quote or estimate of what you pay.
          Hospitals are ordered strictly alphabetically (A–Z). Missing cells indicate the hospital omitted that field or service from its published CMS file.
          “Record dated” is the day (UTC) this hospital's extracted record was last added or changed in the atlas; the hospital's own file may carry a different date.
        </div>

        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Hospital (Alphabetical)</th>
                <th class="num">Gross Charge</th>
                <th class="num">Cash Price</th>
                <th class="num">Min Negotiated</th>
                <th class="num">Max Negotiated</th>
                <th class="num">Payer Plans</th>
                <th>Source &amp; Date</th>
              </tr>
            </thead>
            <tbody id="compare-tbody"></tbody>
          </table>
        </div>
      </section>

      <!-- VIEW 3: US Metro coverage & adapter ledger -->
      <section id="view-coverage" class="panel hidden" role="tabpanel" aria-labelledby="tab-coverage">
        <h2 style="margin-top:0; font-size:18px;">US Metro Coverage, Adapters &amp; Open Slots</h2>
        <p style="margin-top:0; color:var(--ink-muted); font-size:14px;">
          Every extracted hospital is verified with 2-network blind SHA-256 agreement. Format or CDN-hosted files use audited modular adapters under <code>adapters/</code>. Anti-bot gated hosts are never bypassed and are listed transparently as <code>blocked_by_antibot_challenge</code> alongside an offline local-file adapter (<code>adapters/hca-local-file.mjs</code>).
        </p>
        <div id="open-slots-callout" class="note-box" style="margin-top:0; margin-bottom:16px; border:1px solid #e6c675; background:#fef8e7; color:#5a3c06;"></div>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Hospital (Alphabetical)</th>
                <th>Status</th>
                <th>Registered Domain</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody id="coverage-tbody"></tbody>
          </table>
        </div>
      </section>

      <!-- VIEW 4: 100% Client-Side Free Hospital Bill-Fighter -->
      <section id="view-bill-fighter" class="panel hidden" role="tabpanel" aria-labelledby="tab-bill-fighter">
        <div class="bf-disclaimer" role="note">
          Informational tool, not legal or medical advice — all calculations run locally in your browser. Zero network uploads, zero accounts.
        </div>

        <p class="bf-privacy">Switching hospitals or codes clears entries. Your browser address may show both selections. Sharing opens a blank worksheet.</p>
        <div id="bf-clear-status" role="status" class="bf-privacy"></div>
        <div class="controls">
          <div>
            <label for="bf-hospital-select">Hospital</label>
            <select id="bf-hospital-select" autocomplete="off"></select>
          </div>
          <div>
            <label for="bf-procedure-select">Procedure (CPT)</label>
            <select id="bf-procedure-select" autocomplete="off"></select>
          </div>
        </div>

        <div class="bf-toolbar">
          <nav aria-label="Worksheet sections">
            <button type="button" data-bf-jump="bf-charge">1. Charge</button>
            <button type="button" data-bf-jump="bf-assistance">2. Assistance</button>
            <button type="button" data-bf-jump="bf-rights">3. Rights</button>
            <button type="button" data-bf-jump="bf-letter">4. Letter</button>
          </nav>
          <button type="button" id="bf-clear" class="btn-secondary">Clear entries</button>
        </div>

        <div class="bf-grid">
          <div class="bf-card" id="bf-charge" tabindex="-1" role="region" aria-labelledby="bf-charge-heading">
            <h2 id="bf-charge-heading">1. Compare a single charge</h2>
            <p class="bf-item" id="bf-charge-item"></p>
            <p class="bf-sub" id="bf-charge-hint">Use a facility charge before insurance adjustments. Keep the total bill, separate clinician fees and your remaining balance out of this comparison.</p>
            <label for="bf-billed-amount">Charge for one item ($)</label>
            <input id="bf-billed-amount" class="bf-input" type="number" inputmode="decimal" min="0" step="0.01" autocomplete="off" aria-describedby="bf-charge-item bf-charge-hint" />
            <label class="bf-check-item bf-choice">
              <input type="checkbox" id="bf-confirm-code" autocomplete="off" />
              <span id="bf-confirm-label"></span>
            </label>
            <div id="bf-audit-output" class="bf-result-box"></div>
            <p class="bf-sub">A difference is a reason to ask questions. Your insurance terms and adjustments affect what you owe. Compare your bill with the explanation of benefits from your plan.</p>
            <div class="bf-source-links">
              <a href="https://www.cms.gov/initiatives/your-patient-rights/medical-bill-rights/get-help/guides-resources/how-read-your-bill" target="_blank" rel="noopener noreferrer">Read a bill with CMS ↗</a>
              <a href="https://www.ecfr.gov/current/title-45/subtitle-A/subchapter-E/part-180/subpart-A/section-180.20" target="_blank" rel="noopener noreferrer">Federal price definitions ↗</a>
            </div>
          </div>

          <div class="bf-card" id="bf-assistance" role="region" aria-labelledby="bf-assistance-title" tabindex="-1">
            <h2 id="bf-assistance-title">2. Check financial assistance</h2>
            <p class="bf-sub">The hospital decides who qualifies. Its policy may use a percentage of the federal poverty level (FPL). Open the policy below even if you skip this comparison.</p>
            <div class="bf-form-row">
              <div>
                <label for="bf-household-size">Household size</label>
                <input id="bf-household-size" class="bf-input" type="number" inputmode="numeric" min="1" step="1" autocomplete="off" aria-describedby="bf-assistance-note" />
              </div>
              <div>
                <label for="bf-annual-income">Annual income ($)</label>
                <input id="bf-annual-income" class="bf-input" type="number" inputmode="decimal" min="0" step="0.01" autocomplete="off" aria-describedby="bf-assistance-note" />
              </div>
            </div>
            <div class="bf-form-row">
              <div>
                <label for="bf-state">Household area</label>
                <select id="bf-state" class="bf-input" autocomplete="off">
                  <option value="">Choose area</option>
                  <option value="48DC">48 + DC</option>
                  <option value="AK">Alaska</option>
                  <option value="HI">Hawaii</option>
                  <option value="manual">Other / unsure</option>
                </select>
              </div>
              <div>
                <label for="bf-fpl-year">HHS guideline year</label>
                <select id="bf-fpl-year" class="bf-input" autocomplete="off">
                  <option value="2026" selected>2026</option>
                  <option value="2025">2025</option>
                </select>
              </div>
            </div>
            <p class="bf-sub" id="bf-assistance-note">Use a whole number for household size. Check which year, household members and income the policy counts. Household details stay out of the letter.</p>
            <div id="bf-charity-output" class="bf-result-box">
              <div id="bf-income-comparison" role="status" aria-atomic="true"></div>
              <div id="bf-policy-limits" class="bf-audit-grid"></div>
              <div id="bf-policy-evidence"></div>
            </div>
          </div>
        </div>

        <div class="bf-card-full" id="bf-rights" role="region" aria-labelledby="bf-rights-title" tabindex="-1">
          <h2 id="bf-rights-title">3. Check surprise billing questions</h2>
          <p class="bf-sub">Choose how you paid for this care. Federal protections depend on the plan, setting and services.</p>
          <label for="bf-coverage">How was this care billed?</label>
          <select id="bf-coverage" class="bf-input" autocomplete="off" aria-describedby="bf-path-note">
            <option value="">Choose coverage</option>
            <option value="private">Employer or individual plan</option>
            <option value="self-pay">Uninsured or self-pay</option>
            <option value="other">Public coverage or unsure</option>
          </select>
          <p class="bf-date" id="bf-path-note">Changing coverage clears your answers in this section.</p>
          <fieldset id="bf-insured-fields" class="bf-path" disabled hidden>
            <legend>Which circumstances apply?</legend>
            <div class="bf-check-list">
              <label class="bf-check-item">
                <input type="checkbox" id="bf-nsa-emergency" autocomplete="off" />
                <span>Emergency care or services after stabilization</span>
              </label>
              <label class="bf-check-item">
                <input type="checkbox" id="bf-nsa-air" autocomplete="off" />
                <span>Out-of-network air ambulance transport</span>
              </label>
              <label class="bf-check-item">
                <input type="checkbox" id="bf-nsa-oon" autocomplete="off" />
                <span>An out-of-network clinician at an in-network hospital, hospital outpatient department or ambulatory surgical center</span>
              </label>
              <label class="bf-check-item">
                <input type="checkbox" id="bf-nsa-waiver" autocomplete="off" />
                <span>I signed a notice and consent form about out-of-network billing</span>
              </label>
            </div>
          </fieldset>
          <fieldset id="bf-estimate-fields" class="bf-path" disabled hidden>
            <legend>Compare a written good faith estimate with a bill</legend>
            <p class="bf-sub">Use both totals for one provider or facility. Keep hospital and clinician bills separate. A public price from this atlas cannot substitute for your estimate.</p>
            <div class="bf-check-list">
              <label class="bf-check-item"><input type="checkbox" id="bf-estimate-provider" autocomplete="off" />
                <span>The estimate and bill cover the same provider or facility and care.</span></label>
              <label class="bf-check-item"><input type="checkbox" id="bf-estimate-disclosed" autocomplete="off" />
                <span>I told this provider before care that I would pay without using insurance.</span></label>
              <label class="bf-check-item"><input type="checkbox" id="bf-estimate-care" autocomplete="off" />
                <span>I received this care on or after January 1, 2022.</span></label>
              <label class="bf-check-item"><input type="checkbox" id="bf-estimate-written" autocomplete="off" />
                <span>I received a written good faith estimate before the scheduled care.</span></label>
            </div>
            <div class="bf-form-row">
              <div>
                <label for="bf-estimate-total">Estimate total ($)</label>
                <input type="number" inputmode="decimal" id="bf-estimate-total" class="bf-input" min="0" step="0.01" autocomplete="off" />
              </div>
              <div>
                <label for="bf-estimate-bill">Bill total ($)</label>
                <input type="number" inputmode="decimal" id="bf-estimate-bill" class="bf-input" min="0" step="0.01" autocomplete="off" />
              </div>
              <div>
                <label for="bf-estimate-date">Date on initial bill</label>
                <input type="date" id="bf-estimate-date" class="bf-input" min="2022-01-01" autocomplete="off" />
              </div>
            </div>
          </fieldset>
          <div id="bf-nsa-output" class="bf-result-box"></div>
        </div>

        <div class="bf-card-full" id="bf-letter" tabindex="-1" role="region" aria-labelledby="bf-letter-heading">
          <h2 id="bf-letter-heading">4. Review your request letter</h2>
          <p class="bf-sub">Check the hospital, dates and charges before sending through the hospital’s secure channel. The letter requests an itemized bill and application instructions. It does not submit an application or open a dispute.</p>
          <label class="bf-check-item bf-choice">
            <input type="checkbox" id="bf-include-details" autocomplete="off" aria-controls="bf-identity" />
            <span>Include personal details in the letter. Leave unchecked to fill in the placeholders later.</span>
          </label>
          <fieldset id="bf-identity" class="bf-path" disabled hidden>
            <legend>Optional details for this letter</legend>
            <div class="bf-form-row">
              <div>
                <label for="bf-patient-name">Patient or guarantor</label>
                <input id="bf-patient-name" class="bf-input" type="text" autocomplete="off" spellcheck="false" maxlength="120" />
              </div>
              <div>
                <label for="bf-account-number">Account or claim</label>
                <input id="bf-account-number" class="bf-input" type="text" autocomplete="off" spellcheck="false" maxlength="120" />
              </div>
              <div>
                <label for="bf-service-date">Date of service</label>
                <input id="bf-service-date" class="bf-input" type="date" autocomplete="off" />
              </div>
            </div>
          </fieldset>
          <textarea id="bf-packet-output" class="bf-packet-output" readonly autocomplete="off" spellcheck="false" aria-label="Request letter preview"></textarea>
          <p class="bf-privacy">Copy saves the letter to your clipboard. Download saves a text file. Clearing the worksheet leaves those copies on your device.</p>
          <div class="bf-packet-actions">
            <button type="button" id="bf-copy-packet" class="bf-cta-btn">Copy letter</button>
            <button type="button" id="bf-download-packet" class="btn-secondary">Download .txt</button>
            <button type="button" id="bf-clear-letter" class="btn-secondary">Clear entries</button>
            <span id="bf-packet-status" class="share-status" role="status"></span>
          </div>
        </div>

        <div class="bf-help-banner">
          <div>
            <strong>Missing your hospital?</strong> Hospital price files and assistance records are community-maintained and CC0/Apache open.
          </div>
          <div class="bf-help-links">
            <a href="https://loopfunder.com/help-build/hospital-prices" target="_blank" rel="noopener noreferrer">Request or Extract a Hospital ↗</a>
            <a href="https://loopfunder.com/join.txt" target="_blank" rel="noopener noreferrer">Contributor Onboarding (join.txt) ↗</a>
            <a href="https://loopfunder.com/mcp" target="_blank" rel="noopener noreferrer">Loopfunder MCP ↗</a>
          </div>
        </div>
      </section>
    </div>
  </main>

  <footer>
    <div class="wrap">
      <div>
        <strong>Mandatory Notice:</strong> Published by the hospital; not a bill, quote or estimate of what you pay.
      </div>
      <div>
        <strong>Corrections &amp; Data Issues:</strong> Spot a transcription issue, broken MRF URL, or updated hospital filing? Contact <a href="mailto:corrections@loopfunder.com">corrections@loopfunder.com</a>.
      </div>
      <div class="note-box">
        <strong>Verification &amp; Known Limitation:</strong> Each hospital file in this atlas requires blind agreement (threshold = 2) across independent networks producing byte-identical SHA-256 outputs. Blind agreement proves two independent runs fetched the same published file and computed identical results, but someone controlling multiple accounts and networks could still manufacture agreement; a trusted weekly CPU audit re-runs the reference extractor as the backstop.
      </div>
      <div>
        Data licence: <strong>CC0-1.0</strong> · Extractor, adapters &amp; checker code: <strong>Apache-2.0</strong> · Federal rule: <a href="https://www.ecfr.gov/current/title-45/subtitle-A/subchapter-E/part-180" target="_blank" rel="noopener noreferrer">45 CFR Part 180</a>
      </div>
    </div>
  </footer>

  <script id="atlas-data" type="application/json">${safeJson}</script>
  <script>
    (function () {
${atlasStateSource}
${billFighterSource}
      const DATA = JSON.parse(document.getElementById('atlas-data').textContent);
      const hospitals = [...DATA.hospitals].sort((a, b) => a.hospital_name.localeCompare(b.hospital_name, 'en'));
      const hospitalById = new Map(hospitals.map((h) => [h.hospital_id, h]));
      const charityById = new Map(Object.entries(DATA.charity_care || {}));
      const procedures = DATA.procedures;
      const procByCode = new Map(procedures.map((p) => [p.code, p]));
      const cities = [...new Set(hospitals.map((h) => (h.city || '').trim()).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b, 'en')
      );
      const metros = [...new Set(hospitals.map((h) => (h.metro || '').trim()).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b, 'en')
      );

      const fmtMoney = (v) =>
        v === null || v === undefined
          ? null
          : '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

      const fmtBytes = (b) => {
        if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GiB';
        if (b >= 1048576) return (b / 1048576).toFixed(2) + ' MiB';
        return (b / 1024).toFixed(1) + ' KiB';
      };

      const esc = (s) =>
        String(s)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');

      // Controls
      const hospSel = document.getElementById('hospital-select');
      const procSel = document.getElementById('procedure-select');
      const cmpSel = document.getElementById('compare-procedure-select');
      const metroSel = document.getElementById('compare-metro-select');
      const citySel = document.getElementById('compare-city-select');
      const pickerEl = document.getElementById('compare-hospital-picker');
      const clearBtn = document.getElementById('compare-clear-btn');
      const filterSummaryEl = document.getElementById('compare-filter-summary');
      const copyShareBtn = document.getElementById('copy-share-link');
      const shareStatusEl = document.getElementById('share-status');
      const shareNativeBtn = document.getElementById('share-native');
      const linkNoticeEl = document.getElementById('link-notice');
      const headingEl = document.getElementById('page-heading');
      const chartMetricSel = document.getElementById('compare-chart-metric');
      const saveChartBtn = document.getElementById('save-compare-chart');
      const openCardLinkEl = document.getElementById('open-compare-card-link');
      const chartSpreadEl = document.getElementById('compare-chart-spread');
      const chartBarsEl = document.getElementById('compare-chart-bars');
      const chartCaptionEl = document.getElementById('compare-chart-caption');
      const chartStatusEl = document.getElementById('compare-chart-status');
      const headerBfBtn = document.getElementById('header-bf-cta');
      const singleCharityCtaEl = document.getElementById('single-charity-cta');
      const bfHospSel = document.getElementById('bf-hospital-select');
      const bfProcSel = document.getElementById('bf-procedure-select');
      const bfBilledEl = document.getElementById('bf-billed-amount');
      const bfPanel = document.getElementById('view-bill-fighter');
      const bfConfirmCode = document.getElementById('bf-confirm-code');
      const bfIncludeDetails = document.getElementById('bf-include-details');
      const bfIdentity = document.getElementById('bf-identity');
      const bfClearStatus = document.getElementById('bf-clear-status');
      let bfContext = '';
      const bfHouseholdEl = document.getElementById('bf-household-size');
      const bfIncomeEl = document.getElementById('bf-annual-income');
      const bfStateSel = document.getElementById('bf-state');
      const bfYearSel = document.getElementById('bf-fpl-year');
      const bfAuditOutEl = document.getElementById('bf-audit-output');
      const bfCharityOutEl = document.getElementById('bf-charity-output');
      const bfNsaEmergencyEl = document.getElementById('bf-nsa-emergency');
      const bfNsaAirEl = document.getElementById('bf-nsa-air');
      const bfNsaOonEl = document.getElementById('bf-nsa-oon');
      const bfCoverage = document.getElementById('bf-coverage');
      const bfInsuredFields = document.getElementById('bf-insured-fields');
      const bfEstimateFields = document.getElementById('bf-estimate-fields');
      const bfEstimateTotal = document.getElementById('bf-estimate-total');
      const bfEstimateBill = document.getElementById('bf-estimate-bill');
      const bfEstimateDate = document.getElementById('bf-estimate-date');
      if (bfEstimateDate) bfEstimateDate.max = localCalendarDate();
      const bfNsaWaiverEl = document.getElementById('bf-nsa-waiver');
      const bfNsaOutEl = document.getElementById('bf-nsa-output');
      const bfPatientNameEl = document.getElementById('bf-patient-name');
      const bfAccountNumEl = document.getElementById('bf-account-number');
      const bfServiceDateEl = document.getElementById('bf-service-date');
      const bfCopyPacketBtn = document.getElementById('bf-copy-packet');
      const bfDownloadPacketBtn = document.getElementById('bf-download-packet');
      const bfPacketStatusEl = document.getElementById('bf-packet-status');
      const bfPacketOutputEl = document.getElementById('bf-packet-output');
      const canShare = typeof navigator !== 'undefined' && navigator && typeof navigator.share === 'function';
      if (shareNativeBtn) shareNativeBtn.classList.toggle('hidden', !canShare);

      const recordDateText = (h) => (h.record_date ? 'Record dated ' + h.record_date : 'Record date not recorded');

      hospitals.forEach((h) => {
        [hospSel, bfHospSel].filter(Boolean).forEach((sel) => {
          const opt = document.createElement('option');
          opt.value = h.hospital_id;
          opt.textContent = h.hospital_name;
          sel.appendChild(opt);
        });
      });

      procedures.forEach((p) => {
        const label = 'CPT ' + p.code + ' — ' + p.label + ' (' + p.category + ')';
        [procSel, cmpSel, bfProcSel].filter(Boolean).forEach((sel) => {
          const opt = document.createElement('option');
          opt.value = p.code;
          opt.textContent = label;
          sel.appendChild(opt);
        });
      });

      if (metroSel) {
        const allMetroOpt = document.createElement('option');
        allMetroOpt.value = '';
        allMetroOpt.textContent = 'All metros (' + metros.length + ')';
        metroSel.appendChild(allMetroOpt);
        metros.forEach((m) => {
          const opt = document.createElement('option');
          opt.value = m;
          opt.textContent = m;
          metroSel.appendChild(opt);
        });
      }

      const allCityOpt = document.createElement('option');
      allCityOpt.value = '';
      allCityOpt.textContent = 'All cities (' + cities.length + ')';
      citySel.appendChild(allCityOpt);
      cities.forEach((c) => {
        const opt = document.createElement('option');
        opt.value = c;
        opt.textContent = c;
        citySel.appendChild(opt);
      });

      hospitals.forEach((h) => {
        const lbl = document.createElement('label');
        lbl.className = 'picker-chip';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = h.hospital_id;
        cb.setAttribute('data-hospital-id', h.hospital_id);
        const span = document.createElement('span');
        const loc = h.city ? (h.state ? h.city + ', ' + h.state : h.city) : '';
        span.innerHTML = esc(h.hospital_name) + (loc ? ' <span class="picker-city">(' + esc(loc) + ')</span>' : '');
        lbl.appendChild(cb);
        lbl.appendChild(span);
        pickerEl.appendChild(lbl);
      });

      const defaultState = {
        view: 'single',
        cpt: procByCode.has(DEFAULT_CPT_CODE) ? DEFAULT_CPT_CODE : (procedures[0]?.code || DEFAULT_CPT_CODE),
        hospital: hospitals[0]?.hospital_id || ''
      };

      let state = {
        view: defaultState.view,
        cpt: defaultState.cpt,
        hospital: defaultState.hospital,
        hospitals: [],
        city: '',
        metro: ''
      };

      const tabs = [
        ['single', 'tab-single', 'view-single'],
        ['compare', 'tab-compare', 'view-compare'],
        ['coverage', 'tab-coverage', 'view-coverage'],
        ['bill-fighter', 'tab-bill-fighter', 'view-bill-fighter']
      ];

      function setActiveTab(view) {
        document.body?.classList?.toggle('bill-active', view === 'bill-fighter');
        tabs.forEach(([key, btnId, panelId]) => {
          const active = key === view;
          const btn = document.getElementById(btnId);
          const panel = document.getElementById(panelId);
          if (btn) {
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
            btn.tabIndex = active ? 0 : -1;
          }
          if (panel) panel.classList.toggle('hidden', !active);
        });
      }

      function syncControlsFromState() {
        setActiveTab(state.view);
        const targetHosp = hospitalById.has(state.hospital) ? state.hospital : defaultState.hospital;
        const targetCpt = procByCode.has(state.cpt) ? state.cpt : defaultState.cpt;
        hospSel.value = targetHosp;
        procSel.value = targetCpt;
        cmpSel.value = targetCpt;
        if (bfHospSel) bfHospSel.value = targetHosp;
        if (bfProcSel) bfProcSel.value = targetCpt;
        if (metroSel) metroSel.value = state.metro || '';
        citySel.value = state.city || '';
        const selectedSet = new Set(state.hospitals || []);
        const checkboxes = pickerEl.querySelectorAll('input[type="checkbox"]');
        checkboxes.forEach((cb) => {
          cb.checked = selectedSet.has(cb.value);
        });
      }

      const COPY_LABELS = {
        compare: 'Copy link to this comparison',
        single: 'Copy link to this lookup',
        coverage: 'Copy link to this page',
        'bill-fighter': 'Copy blank worksheet link'
      };

      function updateHeading() {
        const isDefault = serializeAtlasState(state, { ...defaultState, omitDefaults: true }, DATA) === '';
        const d = describeAtlasState(state, DATA, { isDefault });
        if (headingEl) {
          headingEl.textContent = d.heading;
          headingEl.classList.toggle('describes', !isDefault);
        }
        document.title = state.view === 'bill-fighter' ? 'Bill help · US Hospital Price Atlas' : d.title;
        copyShareBtn.textContent = COPY_LABELS[state.view] || COPY_LABELS.compare;
      }

      function showLinkNotice(parsed) {
        if (!linkNoticeEl) return;
        const msgs = [];
        const ig = parsed.ignored || { hospitals: 0, cpt: false, hospital: false, other: 0 };
        if (ig.hospitals === 1) {
          msgs.push('1 hospital in this link is not in the published data and was left out.');
        } else if (ig.hospitals > 1) {
          msgs.push(ig.hospitals + ' hospitals in this link are not in the published data and were left out.');
        }
        if (ig.cpt) {
          msgs.push('The procedure code in this link is not in the published data. Showing CPT ' + state.cpt + ' instead.');
        }
        if (ig.hospital) {
          const h = hospitalById.get(state.hospital);
          msgs.push('The hospital in this link is not in the published data. Showing ' + (h ? h.hospital_name : 'the first hospital') + ' instead.');
        }
        if (msgs.length === 0 && parsed.hadUnknownParams) {
          msgs.push('Parts of this link were not recognised and were left out.');
        }
        linkNoticeEl.textContent = msgs.join(' ');
        linkNoticeEl.classList.toggle('hidden', msgs.length === 0);
      }

      function clearLinkNotice() {
        if (!linkNoticeEl) return;
        linkNoticeEl.textContent = '';
        linkNoticeEl.classList.add('hidden');
      }

      function shareUrlForState() {
        const qs = serializeAtlasState(state, {}, DATA);
        const origin = typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
          ? window.location.origin
          : '';
        const pathname = typeof window !== 'undefined' ? (window.location?.pathname || '/') : '/';
        const online = origin.startsWith('https://') || origin.startsWith('http://');
        const base = online ? origin + pathname : 'https://loopfunder.github.io/hospital-prices/';
        return base + (state.view === 'bill-fighter' ? '?view=bill-fighter' : qs);
      }

      function pushUrlState(mode) {
        if (bfContext && bfContext !== state.hospital + ':' + state.cpt) renderBillFighter();
        updateHeading();
        if (typeof window === 'undefined' || !window.history) return;
        const fn = mode === 'push' ? window.history.pushState : window.history.replaceState;
        if (typeof fn !== 'function') return;
        const qs = serializeAtlasState(state, { ...defaultState, omitDefaults: true }, DATA);
        const pathname = window.location?.pathname || '/';
        const nextUrl = pathname + qs;
        try {
          fn.call(window.history, null, '', nextUrl);
        } catch {
          // Ignore in restricted origins (e.g. file://)
        }
      }

      function renderSingle() {
        const h = hospitalById.get(hospSel.value) || hospitals[0];
        if (!h) return;
        const code = procSel.value;
        const meta = procByCode.get(code);
        const rec = h.procedures[code];

        document.getElementById('single-proc-summary').innerHTML =
          '<span class="proc-code">CPT ' + esc(meta.code) + '</span>' +
          '<strong>' + esc(meta.label) + '</strong> · ' + esc(meta.category) +
          '<div style="color:var(--ink-muted);margin-top:4px;">' + esc(meta.description) + '</div>';

        const cards = [
          { label: 'Gross Charge (Chargemaster)', value: fmtMoney(rec.gross_charge), missing: 'Not published in MRF' },
          { label: 'Discounted Cash Price', value: fmtMoney(rec.cash_price), missing: 'Not published in MRF' },
          { label: 'Minimum Negotiated Rate', value: fmtMoney(rec.min_negotiated), missing: 'Not published in MRF' },
          { label: 'Maximum Negotiated Rate', value: fmtMoney(rec.max_negotiated), missing: 'Not published in MRF' },
          { label: 'Payer Plans with Dollar Rates', value: String(rec.payer_rate_count) + ' plans', missing: '0 plans' }
        ];

        const sourceLine =
          '<div class="metric-source">Source: <a href="' + esc(h.source_url) + '" target="_blank" rel="noopener noreferrer">hospital price file</a> · ' +
          esc(recordDateText(h)) + '</div>';
        document.getElementById('single-metrics').innerHTML = cards
          .map(
            (c) =>
              '<div class="metric">' +
              '<div class="metric-label">' + esc(c.label) + '</div>' +
              '<div class="metric-value' + (c.value === null ? ' missing' : '') + '">' +
              esc(c.value === null ? c.missing : c.value) +
              '</div>' + sourceLine + '</div>'
          )
          .join('');

        const hostSummary = h.mrf_host
          ? '<code>' + esc(h.registered_domain) + '</code> → CDN <code>' + esc(h.mrf_host) + '</code> (verified via ' + esc(h.mrf_host_verified_via) + ')'
          : '<code>' + esc(h.registered_domain) + '</code>';

        const cityStateTag = h.city ? ' (' + esc(h.city) + (h.state ? ', ' + esc(h.state) : '') + ')' : '';
        document.getElementById('single-provenance').innerHTML =
          '<div><strong>Facility:</strong> ' + esc(h.hospital_name) + (h.address ? ' — ' + esc(h.address) : '') + cityStateTag + (h.metro ? ' · ' + esc(h.metro) : '') + '</div>' +
          '<div><strong>Official Hospital MRF File:</strong> <a href="' + esc(h.source_url) + '" target="_blank" rel="noopener noreferrer">' + esc(h.source_url) + '</a></div>' +
          (h.source_page_url
            ? '<div><strong>Hospital Transparency Page:</strong> <a href="' + esc(h.source_page_url) + '" target="_blank" rel="noopener noreferrer">' + esc(h.source_page_url) + '</a></div>'
            : '') +
          '<div><strong>Source File Size &amp; Schema:</strong> ' + esc(fmtBytes(h.source_bytes)) + ' (' + h.source_bytes.toLocaleString('en-US') + ' bytes) · CMS Template v' + esc(h.template_version) + ' · Domain verified: ' + hostSummary + '</div>' +
          (h.adapter
            ? '<div><strong>Adapter:</strong> <code>adapters/' + esc(h.adapter) + '.mjs</code>' + (h.adapter_notes ? ' — ' + esc(h.adapter_notes) : '') + '</div>'
            : '') +
          '<div><strong>Record date:</strong> ' + esc(h.record_date || 'not recorded') + ' (day this extracted record was last added or changed in the atlas)</div>' +
          '<div><strong>Source MRF SHA-256:</strong> <span class="hash">' + esc(h.source_sha256) + '</span></div>' +
          '<div><strong>Canonical prices.json SHA-256:</strong> <span class="hash">' + esc(h.canonical_sha256) + '</span> (' + h.canonical_bytes + ' bytes)</div>';

        if (singleCharityCtaEl) {
          const pol = charityById.get(h.hospital_id);
          if (pol) {
            const statusLabel =
              pol.tax_status === 'nonprofit_501r'
                ? 'IRS 501(r) Nonprofit'
                : pol.tax_status === 'public_district'
                  ? 'Public Hospital District'
                  : 'For-Profit Facility';
            const tierBits = ['Policy record ' + (pol.verified_at || 'undated')];
            if (pol.free_care_fpl_pct !== null) tierBits.push('free care threshold ' + pol.free_care_fpl_pct + '% FPL');
            if (pol.discount_fpl_pct !== null) tierBits.push('discount threshold ' + pol.discount_fpl_pct + '% FPL');
            if (pol.application_window_days !== null) tierBits.push(pol.application_window_days + '-day application window');
            const fapLinkHtml = pol.fap_url
              ? ' · <a href="' + esc(pol.fap_url) + '" target="_blank" rel="noopener noreferrer" style="color:var(--accent);">Official FAP Policy ↗</a>'
              : ' · No policy link recorded';
            singleCharityCtaEl.innerHTML =
              '<div class="sc-info">' +
              '<div class="sc-title">Charity Care &amp; Bill-Fighter Status: ' + esc(statusLabel) + '</div>' +
              '<div style="color:var(--ink-muted);">' +
              esc(tierBits.join(' · ')) +
              fapLinkHtml +
              '</div></div>' +
              '<button type="button" class="bf-cta-btn" data-fight-hospital="' + esc(h.hospital_id) + '">Fight a Bill / Check Charity Care →</button>';
          } else {
            singleCharityCtaEl.innerHTML =
              '<div class="sc-info"><div class="sc-title">Free Hospital Bill-Fighter</div><div style="color:var(--ink-muted);">Audit charges against published CMS rates and check charity care eligibility locally in your browser.</div></div>' +
              '<button type="button" class="bf-cta-btn" data-fight-hospital="' + esc(h.hospital_id) + '">Fight a Bill / Check Charity Care →</button>';
          }
        }
      }

      function renderCompare() {
        const code = cmpSel.value;
        const meta = procByCode.get(code);
        const filtered = filterCompareHospitals(hospitals, {
          metro: state.metro,
          city: state.city,
          selectedIds: state.hospitals
        });

        document.getElementById('compare-proc-summary').innerHTML =
          '<span class="proc-code">CPT ' + esc(meta.code) + '</span>' +
          '<strong>' + esc(meta.label) + '</strong> · ' + esc(meta.category) +
          '<div style="color:var(--ink-muted);margin-top:4px;">' + esc(meta.description) + '</div>';

        const parts = ['Showing ' + filtered.length + ' of ' + hospitals.length + ' hospitals (alphabetical)'];
        if (state.metro) parts.push('Metro: ' + state.metro);
        if (state.city) parts.push('City: ' + state.city);
        if (state.hospitals.length > 0) parts.push(state.hospitals.length + ' selected');
        filterSummaryEl.textContent = parts.join(' · ');

        const tbody = document.getElementById('compare-tbody');
        renderCompareChart(filtered, code, meta);
        if (filtered.length === 0) {
          tbody.innerHTML =
            '<tr><td colspan="7" style="color:var(--ink-muted);text-align:center;padding:18px;">No hospitals match the active metro, city, and selection filter. Use Clear filter to view all hospitals.</td></tr>';
          return;
        }

        tbody.innerHTML = filtered
          .map((h) => {
            const r = h.procedures[code];
            const cell = (v) =>
              v === null
                ? '<span style="color:var(--ink-muted);font-size:12px;">Not published</span>'
                : esc(fmtMoney(v));
            const locationLine = h.address || (h.city ? h.city + (h.state ? ', ' + h.state : '') : '');
            const metroLine = h.metro ? ' · ' + h.metro : '';
            return (
              '<tr data-hospital-id="' + esc(h.hospital_id) + '">' +
              '<td><strong>' + esc(h.hospital_name) + '</strong><div style="font-size:12px;color:var(--ink-muted);">' + esc(locationLine + metroLine) + '</div>' +
              '<div class="row-source-narrow">Source: <a href="' + esc(h.source_url) + '" target="_blank" rel="noopener noreferrer">hospital price file</a> · ' + esc(recordDateText(h)) + '</div></td>' +
              '<td class="num">' + cell(r.gross_charge) + '</td>' +
              '<td class="num">' + cell(r.cash_price) + '</td>' +
              '<td class="num">' + cell(r.min_negotiated) + '</td>' +
              '<td class="num">' + cell(r.max_negotiated) + '</td>' +
              '<td class="num">' + esc(String(r.payer_rate_count)) + '</td>' +
              '<td><a href="' + esc(h.source_url) + '" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-size:12px;">Official MRF (v' + esc(h.template_version) + ')</a>' +
              '<div class="row-date">' + esc(recordDateText(h)) + '</div>' +
              '<div style="margin-top:4px;"><span class="hash" title="' + esc(h.source_sha256) + '">' + esc(h.source_sha256.slice(0, 16)) + '…</span></div>' +
              '<button type="button" class="bf-inline-btn" data-fight-hospital="' + esc(h.hospital_id) + '">Bill help →</button></td>' +
              '</tr>'
            );
          })
          .join('');
      }

      const CHART_METRICS = {
        cash: { key: 'cash', field: 'cash_price', label: 'Cash price', titleLabel: 'discounted cash price' },
        gross: { key: 'gross', field: 'gross_charge', label: 'Gross charge', titleLabel: 'gross charge' },
        max: { key: 'max', field: 'max_negotiated', label: 'Max negotiated', titleLabel: 'max negotiated rate' },
        min: { key: 'min', field: 'min_negotiated', label: 'Min negotiated', titleLabel: 'min negotiated rate' }
      };
      const CHART_METRIC_ORDER = ['cash', 'gross', 'max', 'min'];

      function hospitalLocationLabel(h) {
        if (h.city && h.state) return h.city + ', ' + h.state;
        const m = typeof h.address === 'string' && h.address.match(/,\s*([A-Z]{2})\s+\d{5}/);
        if (h.city && m) return h.city + ', ' + m[1];
        if (h.city) return h.city;
        return h.metro || '';
      }

      function fmtChartMoney(v) {
        if (typeof v !== 'number' || !Number.isFinite(v)) return 'Not published';
        const decimals = Math.abs(v) >= 100 ? 0 : 2;
        return '$' + v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
      }

      function selectChartModel(filtered, code, requestedKey, maxBars) {
        const order = [requestedKey, ...CHART_METRIC_ORDER.filter((k) => k !== requestedKey)];
        let metric = CHART_METRICS[requestedKey] || CHART_METRICS.cash;
        for (const key of order) {
          const m = CHART_METRICS[key];
          if (filtered.some((h) => typeof h.procedures?.[code]?.[m.field] === 'number' && h.procedures[code][m.field] > 0)) {
            metric = m;
            break;
          }
        }
        const priced = filtered
          .map((h) => ({
            hospital: h,
            value: typeof h.procedures?.[code]?.[metric.field] === 'number' && h.procedures[code][metric.field] > 0
              ? h.procedures[code][metric.field]
              : null
          }))
          .sort((a, b) => {
            if (a.value !== null && b.value !== null && b.value !== a.value) return b.value - a.value;
            if (a.value !== null && b.value === null) return -1;
            if (a.value === null && b.value !== null) return 1;
            return a.hospital.hospital_name.localeCompare(b.hospital.hospital_name, 'en');
          });

        const withValues = priced.filter((p) => p.value !== null);
        let rows;
        if (withValues.length > maxBars && state.hospitals.length === 0) {
          // Showcase full spread when comparing many hospitals.
          const picked = [];
          const used = new Set();
          const addIdx = (i) => {
            const c = Math.max(0, Math.min(withValues.length - 1, i));
            if (!used.has(c)) { used.add(c); picked.push(withValues[c]); }
          };
          addIdx(0);
          const secondHi = withValues.findIndex((p, i) => i > 0 && p.value !== withValues[0].value);
          addIdx(secondHi >= 0 ? secondHi : 1);
          addIdx(withValues.length - 1);
          const secondLo = withValues.findLastIndex((p, i) => i < withValues.length - 1 && p.value !== withValues[withValues.length - 1].value);
          addIdx(secondLo >= 0 ? secondLo : withValues.length - 2);
          const rem = maxBars - picked.length;
          for (let i = 1; i <= rem; i++) addIdx(Math.round((i / (rem + 1)) * (withValues.length - 1)));
          for (let i = 0; i < withValues.length && picked.length < maxBars; i++) addIdx(i);
          rows = picked.sort((a, b) => b.value - a.value);
        } else {
          rows = priced.slice(0, maxBars);
        }

        const vals = rows.map((r) => r.value).filter((v) => v !== null);
        const maxVal = vals.length ? Math.max(...vals) : 0;
        const minVal = vals.length ? Math.min(...vals) : 0;
        const ratio = vals.length >= 2 && minVal > 0 ? maxVal / minVal : null;
        return { metric, rows, totalCount: filtered.length, maxVal, minVal, ratio, pricedCount: vals.length };
      }

      let lastCompareContext = null;

      function renderCompareChart(filtered, code, meta) {
        if (!chartBarsEl) return;
        const reqKey = (chartMetricSel && chartMetricSel.value) || 'cash';
        const model = selectChartModel(filtered, code, reqKey, 8);
        lastCompareContext = { filtered, code, meta, reqKey };

        if (openCardLinkEl) {
          const qs = new URLSearchParams();
          qs.set('code', code);
          if (filtered.length > 0 && filtered.length < hospitals.length) {
            qs.set('hospitals', filtered.slice(0, 12).map((h) => h.hospital_id).join(','));
          }
          if (model.metric.key !== 'cash') qs.set('metric', model.metric.key);
          openCardLinkEl.setAttribute('href', 'https://loopfunder.com/help-build/hospital-prices/compare?' + qs.toString());
        }

        if (chartSpreadEl) {
          if (model.ratio && model.ratio >= 1.1) {
            chartSpreadEl.textContent = model.ratio.toFixed(1) + '× price gap · ' + fmtChartMoney(model.minVal) + ' – ' + fmtChartMoney(model.maxVal);
            chartSpreadEl.classList.remove('hidden');
          } else if (model.pricedCount >= 2) {
            chartSpreadEl.textContent = fmtChartMoney(model.minVal) + ' – ' + fmtChartMoney(model.maxVal);
            chartSpreadEl.classList.remove('hidden');
          } else {
            chartSpreadEl.classList.add('hidden');
          }
        }

        if (model.rows.length === 0) {
          chartBarsEl.innerHTML = '<div style="color:var(--ink-muted);font-size:13px;padding:6px 0;">Select hospitals above to compare published prices visually.</div>';
          return;
        }

        chartBarsEl.innerHTML = model.rows.map((row) => {
          const isMax = model.pricedCount >= 2 && row.value !== null && row.value === model.maxVal && model.maxVal > model.minVal;
          const isMin = model.pricedCount >= 2 && row.value !== null && row.value === model.minVal && model.maxVal > model.minVal;
          const color = row.value === null ? '#d5cec0' : isMax ? '#c2410c' : isMin ? '#0f6b64' : '#d98a1f';
          const pct = row.value !== null && model.maxVal > 0 ? Math.max(3, Math.round((row.value / model.maxVal) * 100)) : 0;
          const loc = hospitalLocationLabel(row.hospital);
          const tag = isMax ? '<span class="chart-val-tag" style="color:#c2410c;">Highest</span>' : isMin ? '<span class="chart-val-tag" style="color:#0f6b64;">Lowest</span>' : '';
          return (
            '<div class="chart-row">' +
            '<div class="chart-hosp" title="' + esc(row.hospital.hospital_name) + '">' + esc(row.hospital.hospital_name) +
            (loc ? '<div class="chart-hosp-sub">' + esc(loc) + '</div>' : '') + '</div>' +
            '<div class="chart-track">' + (row.value !== null ? '<div class="chart-fill" style="width:' + pct + '%;background:' + color + ';"></div>' : '') + '</div>' +
            '<div class="chart-val" style="color:' + (isMax ? '#c2410c' : isMin ? '#0f6b64' : 'var(--ink)') + ';">' + esc(fmtChartMoney(row.value)) + tag + '</div>' +
            '</div>'
          );
        }).join('');

        if (chartCaptionEl) {
          const fallbackNote = model.metric.key !== reqKey ? ' (fallback to ' + model.metric.label + '; requested metric not published)' : '';
          chartCaptionEl.textContent =
            'Showing ' + model.rows.length + ' of ' + filtered.length + ' hospitals · ' + model.metric.label + fallbackNote + ' · Table below stays A–Z';
        }
      }

      function fillRoundedRect(ctx, x, y, w, h, r) {
        const radius = Math.min(r, w / 2, h / 2);
        ctx.beginPath();
        ctx.moveTo(x + radius, y);
        ctx.arcTo(x + w, y, x + w, y + h, radius);
        ctx.arcTo(x + w, y + h, x, y + h, radius);
        ctx.arcTo(x, y + h, x, y, radius);
        ctx.arcTo(x, y, x + w, y, radius);
        ctx.closePath();
        ctx.fill();
      }

      function strokeRoundedRect(ctx, x, y, w, h, r) {
        const radius = Math.min(r, w / 2, h / 2);
        ctx.beginPath();
        ctx.moveTo(x + radius, y);
        ctx.arcTo(x + w, y, x + w, y + h, radius);
        ctx.arcTo(x + w, y + h, x, y + h, radius);
        ctx.arcTo(x, y + h, x, y, radius);
        ctx.arcTo(x, y, x + w, y, radius);
        ctx.closePath();
        ctx.stroke();
      }

      function truncateCanvasText(ctx, text, maxWidth) {
        if (ctx.measureText(text).width <= maxWidth) return text;
        let out = text;
        while (out.length > 4 && ctx.measureText(out + '…').width > maxWidth) {
          out = out.slice(0, -1);
        }
        return out + '…';
      }

      function exportComparisonChartPng() {
        if (!lastCompareContext || typeof document === 'undefined' || typeof document.createElement !== 'function') return;
        const { filtered, code, meta, reqKey } = lastCompareContext;
        if (!filtered.length) {
          if (chartStatusEl) chartStatusEl.textContent = 'Select at least one hospital first.';
          return;
        }
        const model = selectChartModel(filtered, code, reqKey, 6);
        const canvas = document.createElement('canvas');
        if (!canvas || typeof canvas.getContext !== 'function') return;
        canvas.width = 1200;
        canvas.height = 630;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const fontSans = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

        // Archival paper background
        ctx.fillStyle = '#f6f1e7';
        ctx.fillRect(0, 0, 1200, 630);

        // CPT pill + eyebrow
        ctx.fillStyle = '#0f6b64';
        fillRoundedRect(ctx, 48, 36, 98, 28, 6);
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 13px ' + fontSans;
        ctx.textBaseline = 'middle';
        ctx.fillText('CPT ' + code, 62, 50);

        ctx.fillStyle = '#5c5a54';
        ctx.font = '700 14px ' + fontSans;
        ctx.fillText((meta.category || 'HOSPITAL PROCEDURE').toUpperCase() + ' · HOSPITAL PRICE ATLAS', 158, 50);

        // Procedure title
        ctx.fillStyle = '#151513';
        const titleSize = meta.label.length <= 28 ? 38 : meta.label.length <= 42 ? 32 : 26;
        ctx.font = '700 ' + titleSize + 'px ' + fontSans;
        ctx.textBaseline = 'top';
        ctx.fillText(truncateCanvasText(ctx, meta.label, 760), 48, 76);

        ctx.fillStyle = '#5c5a54';
        ctx.font = '500 17px ' + fontSans;
        ctx.fillText(
          'Published ' + model.metric.titleLabel + ' across ' + model.totalCount + ' verified ' + (model.totalCount === 1 ? 'hospital' : 'hospitals') + ' (CMS 45 CFR 180)',
          48,
          124
        );

        // Spread callout badge
        const badgeW = 248;
        const badgeH = 74;
        const badgeX = 1200 - 48 - badgeW;
        const badgeY = 36;
        ctx.fillStyle = '#151513';
        fillRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 12);
        const badgeHead = model.ratio && model.ratio >= 1.1
          ? model.ratio.toFixed(1) + '× price gap'
          : model.pricedCount >= 2
            ? fmtChartMoney(model.minVal) + ' – ' + fmtChartMoney(model.maxVal)
            : model.rows.length + ' verified';
        const badgeSub = model.pricedCount >= 2
          ? fmtChartMoney(model.minVal) + ' to ' + fmtChartMoney(model.maxVal)
          : model.metric.label;
        ctx.textAlign = 'right';
        ctx.fillStyle = '#f59e0b';
        ctx.font = '700 26px ' + fontSans;
        ctx.fillText(badgeHead, badgeX + badgeW - 18, badgeY + 14);
        ctx.fillStyle = '#dcd6c8';
        ctx.font = '500 14px ' + fontSans;
        ctx.fillText(badgeSub, badgeX + badgeW - 18, badgeY + 46);
        ctx.textAlign = 'left';

        // Inner chart panel
        const panelX = 48;
        const panelY = 164;
        const panelW = 1104;
        const panelH = 398;
        ctx.fillStyle = '#fffdf9';
        fillRoundedRect(ctx, panelX, panelY, panelW, panelH, 14);
        ctx.strokeStyle = '#ded7c8';
        ctx.lineWidth = 1.5;
        strokeRoundedRect(ctx, panelX, panelY, panelW, panelH, 14);

        const rowCount = Math.max(1, model.rows.length);
        const innerTop = panelY + 24;
        const innerH = panelH - 48;
        const slotH = innerH / rowCount;
        const barH = Math.min(28, Math.max(18, Math.round(slotH * 0.42)));
        const trackX = panelX + 432;
        const trackW = 478;
        const valRightX = panelX + panelW - 26;

        model.rows.forEach((row, idx) => {
          const cy = innerTop + slotH * idx + slotH / 2;
          const isMax = model.pricedCount >= 2 && row.value !== null && row.value === model.maxVal && model.maxVal > model.minVal;
          const isMin = model.pricedCount >= 2 && row.value !== null && row.value === model.minVal && model.maxVal > model.minVal;
          const barColor = row.value === null ? '#d5cec0' : isMax ? '#c2410c' : isMin ? '#0f6b64' : '#d98a1f';

          // Hospital name + location
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';
          ctx.fillStyle = '#151513';
          ctx.font = '700 17px ' + fontSans;
          ctx.fillText(truncateCanvasText(ctx, row.hospital.hospital_name, 392), panelX + 26, cy - 8);
          const loc = hospitalLocationLabel(row.hospital);
          if (loc) {
            ctx.fillStyle = '#6b6860';
            ctx.font = '500 13px ' + fontSans;
            ctx.fillText(truncateCanvasText(ctx, loc, 392), panelX + 26, cy + 12);
          }

          // Bar track + filled bar
          const barY = cy - barH / 2;
          ctx.fillStyle = '#ede7da';
          fillRoundedRect(ctx, trackX, barY, trackW, barH, 6);
          if (row.value !== null && model.maxVal > 0) {
            const w = Math.max(12, Math.round((row.value / model.maxVal) * trackW));
            ctx.fillStyle = barColor;
            fillRoundedRect(ctx, trackX, barY, w, barH, 6);
          } else {
            ctx.fillStyle = '#8a857b';
            ctx.font = '500 12px ' + fontSans;
            ctx.fillText('Not published in hospital file', trackX + 10, cy);
          }

          // Right-aligned price + extreme tag
          ctx.textAlign = 'right';
          ctx.fillStyle = isMax ? '#c2410c' : isMin ? '#0f6b64' : '#151513';
          ctx.font = row.value !== null ? '700 20px ' + fontSans : '600 13px ' + fontSans;
          ctx.fillText(fmtChartMoney(row.value), valRightX, isMax || isMin ? cy - 7 : cy);
          if (isMax || isMin) {
            ctx.font = '700 11px ' + fontSans;
            ctx.fillText(isMax ? 'HIGHEST' : 'LOWEST', valRightX, cy + 11);
          }
          ctx.textAlign = 'left';
        });

        // Footer hairline + attribution
        ctx.strokeStyle = '#ded7c8';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(48, 578);
        ctx.lineTo(1152, 578);
        ctx.stroke();

        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#6b6860';
        ctx.font = '500 14px ' + fontSans;
        ctx.fillText('Published by each hospital (CMS MRF) · Not a bill, quote, or estimate', 48, 602);
        ctx.textAlign = 'right';
        ctx.fillStyle = '#0f6b64';
        ctx.font = '700 16px ' + fontSans;
        ctx.fillText('loopfunder.com/help-build/hospital-prices', 1152, 602);
        ctx.textAlign = 'left';

        const filename = 'hospital-prices-cpt-' + code + '-' + model.metric.key + '.png';
        const triggerDownload = (href, revokeLater) => {
          const a = document.createElement('a');
          a.href = href;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          if (typeof a.remove === 'function') a.remove();
          if (revokeLater && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            setTimeout(() => URL.revokeObjectURL(href), 2000);
          }
          if (chartStatusEl) chartStatusEl.textContent = 'Saved ' + filename + ' (1200×630 PNG).';
        };

        if (typeof canvas.toBlob === 'function') {
          canvas.toBlob((blob) => {
            if (!blob || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
            triggerDownload(URL.createObjectURL(blob), true);
          }, 'image/png');
        } else if (typeof canvas.toDataURL === 'function') {
          triggerDownload(canvas.toDataURL('image/png'), false);
        }
      }

      if (chartMetricSel) {
        chartMetricSel.addEventListener('change', () => {
          renderCompare();
        });
      }
      if (saveChartBtn) {
        saveChartBtn.addEventListener('click', () => {
          exportComparisonChartPng();
        });
      }

      function renderCoverage() {
        const openSlots = DATA.non_extracted.filter((s) => s.status === 'open');
        const calloutEl = document.getElementById('open-slots-callout');
        if (calloutEl) {
          if (openSlots.length > 0) {
            calloutEl.innerHTML =
              '<strong>Texas Expansion Open:</strong> ' +
              esc(String(openSlots.length)) +
              ' live-verified Texas hospitals are open for blind-agreed extraction on ' +
              '<a href="https://loopfunder.com/help-build/hospital-prices" style="color:#0f6b64;font-weight:600;">loopfunder.com/help-build/hospital-prices ↗</a>.';
            calloutEl.classList.remove('hidden');
          } else {
            calloutEl.classList.add('hidden');
          }
        }

        const rows = [
          ...hospitals.map((h) => ({
            name: h.hospital_name,
            address: (h.address || (h.city ? h.city + (h.state ? ', ' + h.state : '') : '')) + (h.metro ? ' · ' + h.metro : ''),
            status: h.adapter ? 'extracted (adapter)' : 'extracted',
            pillClass: 'ready',
            domain: h.mrf_host ? h.registered_domain + ' → ' + h.mrf_host : h.registered_domain,
            detail:
              'CMS v' +
              h.template_version +
              ' · ' +
              fmtBytes(h.source_bytes) +
              (h.adapter ? ' · adapter: ' + h.adapter : '') +
              ' · Verified SHA-256: ' +
              h.source_sha256.slice(0, 16) +
              '…'
          })),
          ...DATA.non_extracted.map((s) => ({
            name: s.hospital_name,
            address: s.address || s.metro || '',
            status: s.status === 'open' ? 'open' : s.status,
            pillClass:
              s.status === 'blocked_by_antibot_challenge'
                ? 'blocked'
                : s.status === 'open'
                  ? 'open'
                  : '',
            domain: s.mrf_host ? s.registered_domain + ' → ' + s.mrf_host : s.registered_domain || '',
            detail:
              s.status === 'open'
                ? (s.metro ? s.metro + ' · ' : '') +
                  (s.expected_format ? 'Format: ' + s.expected_format + ' · ' : '') +
                  (s.adapter ? 'adapter: ' + s.adapter + ' · ' : '') +
                  s.status_reason
                : s.status_reason
          }))
        ].sort((a, b) => a.name.localeCompare(b.name, 'en'));

        document.getElementById('coverage-tbody').innerHTML = rows
          .map(
            (row) =>
              '<tr>' +
              '<td><strong>' + esc(row.name) + '</strong><div style="font-size:12px;color:var(--ink-muted);">' + esc(row.address) + '</div></td>' +
              '<td><span class="pill ' + esc(row.pillClass) + '">' + esc(row.status) + '</span></td>' +
              '<td><code>' + esc(row.domain) + '</code></td>' +
              '<td style="font-size:13px;color:var(--ink-muted);">' + esc(row.detail) + '</td>' +
              '</tr>'
          )
          .join('');
      }

      function sourceLink(url, label) {
        return '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(label) + ' ↗</a>';
      }

      function renderAssistance(policy) {
        const guide = getAssistanceGuide(policy);
        const year = bfYearSel.value;
        const result = screenCharityCare({
          policy, householdSize: bfHouseholdEl.value, annualIncome: bfIncomeEl.value,
          state: bfStateSel.value, year
        });
        const comparison = document.getElementById('bf-income-comparison');
        const incomplete = bfStateSel.value === 'manual'
          ? 'Ask the hospital which guideline applies to your household.'
          : 'Choose the area for your household and fill both fields to compare income.';
        const invalid = !bfIncomeEl.validity.valid || !bfHouseholdEl.validity.valid ||
          (bfIncomeEl.value && usdCents(bfIncomeEl.value) === null);
        const message = result
          ? '<strong>' + esc(result.headline) + '</strong><div>' + esc(result.summary) + '</div>'
          : esc(invalid ? 'Use a positive whole household size and an income of $0 or more, to the cent.' : incomplete);
        if (comparison.innerHTML !== message) comparison.innerHTML = message;

        const limit = (title, pct, income) =>
          '<div class="bf-mini-metric"><div class="bf-mini-label">' + title + '</div>' +
          '<div class="bf-mini-val">' + (pct === null ? 'Not recorded' : esc(pct + '% FPL')) + '</div>' +
          (income != null ? '<div>' + esc(fmtUsdExact(income)) + ' per year</div>' : '') + '</div>';
        document.getElementById('bf-policy-limits').innerHTML =
          limit('Free care threshold', guide.freeCareFplPct, result?.freeCareIncome) +
          limit('Discount threshold', guide.discountFplPct, result?.discountIncome);

        const sources = document.getElementById('bf-policy-evidence');
        const key = policy.hospital_id + ':' + year;
        if (sources.dataset.key === key) return;
        sources.dataset.key = key;
        const links = [];
        if (guide.fapUrl) links.push(sourceLink(guide.fapUrl, 'Hospital policy'));
        if (guide.sourceUrl && guide.sourceUrl !== guide.fapUrl) {
          links.push(sourceLink(guide.sourceUrl, guide.fapUrl ? 'Source document' : 'Billing page'));
        }
        links.push(sourceLink(HHS_FPL_GUIDELINES[year].noticeUrl, year + ' HHS guideline'));
        const rights = guide.statutoryRights;
        const rightsHtml = rights.length
          ? '<ul>' + rights.map((item) => '<li>' + esc(item) + '</li>').join('') + '</ul>' +
            '<div class="bf-source-links">' +
            sourceLink(ASSISTANCE_SOURCES.policy, 'IRS policy rules') +
            sourceLink(ASSISTANCE_SOURCES.charges, 'Charge limits') +
            sourceLink(ASSISTANCE_SOURCES.collections, 'Collection timing') + '</div>'
          : '<p>Ask the facility for its own deadlines, charge limits, hardship process and list of covered providers.</p>';
        sources.innerHTML =
          '<div class="bf-source-links">' + links.join('') + '</div>' +
          '<p class="bf-date">Policy record ' + esc(guide.policyVerifiedAt || 'undated') +
          ' · Federal guidance reviewed ' + esc(guide.guidanceCheckedAt) + '</p>' +
          (!guide.fapUrl ? '<p>No policy link recorded. Ask the billing office directly.</p>' : '') +
          '<details><summary>How to apply and what to ask</summary>' +
          '<p>Ask for the current form, the deadline for this bill, supporting documents and a secure way to submit them. Keep a dated copy.</p>' +
          (guide.applicationWindowDays !== null
            ? '<p>The policy record lists ' + esc(guide.applicationWindowDays) + ' days. Confirm the start date and any extensions.</p>' : '') +
          rightsHtml + '</details>' +
          '<details><summary>Hospital record and source notes</summary>' +
          '<p>' + esc(guide.notes || 'No source notes recorded.') + '</p>' +
          (guide.sourceSha256 ? '<p>Recorded SHA-256 <code>' + esc(guide.sourceSha256) + '</code></p>' : '') +
          '</details>';
      }

      function renderBillingRights() {
        const coverage = bfCoverage.value;
        const result = checkNoSurprisesAct({
          coverage,
          isEmergency: bfNsaEmergencyEl.checked,
          isAirAmbulance: bfNsaAirEl.checked,
          isOonAtInNetworkFacility: bfNsaOonEl.checked,
          hasConsentWaiverSigned: bfNsaWaiverEl.checked,
          estimate: {
            estimate: bfEstimateTotal.value,
            bill: bfEstimateBill.value,
            initialBillDate: bfEstimateDate.value,
            sameProvider: document.getElementById('bf-estimate-provider').checked,
            writtenEstimate: document.getElementById('bf-estimate-written').checked,
            toldProvider: document.getElementById('bf-estimate-disclosed').checked,
            recentCare: document.getElementById('bf-estimate-care').checked
          }
        });
        const comparison = result.comparison;
        const links = [];
        let message = '';
        let guidance = '';
        if (comparison) {
          const difference = comparison.difference;
          if (difference !== null) {
            message += '<strong>' + esc(difference === 0 ? 'The totals match' :
              fmtUsdExact(Math.abs(difference)) + (difference > 0 ? ' above' : ' below') + ' the estimate') + '</strong>';
          }
          message += '<div>' + esc(comparison.nextStep) + '</div>';
          if (comparison.planningDate) {
            message += '<p><strong>Planning date · ' + esc(comparison.planningDate) +
              '</strong><br>120 calendar days after the date on the first bill. Confirm timing with CMS now.</p>';
          }
          guidance =
            '<p>The federal patient-provider dispute process uses a $400 difference for one provider or facility. CMS asks for the printed date of the first bill. The federal rule refers to when you received it. If dates differ, keep proof of delivery and contact CMS promptly.</p>' +
            '<p><strong>The letter below does not open a dispute.</strong> Check estimate timing, required documents and fees on the CMS site. Start the federal process there separately.</p>';
          links.push(sourceLink(BILLING_RIGHTS.dispute, 'Review conditions and start with CMS'),
            sourceLink(BILLING_RIGHTS.rule, '45 CFR § 149.620'),
            sourceLink(BILLING_RIGHTS.selfPay, 'Self-pay rights'));
        } else {
          if (coverage === 'private') {
            message = result.triggers.map((t) =>
              '<p><strong>' + esc(t.title) + '</strong><br>' + esc(t.summary) + '<br><small>' + esc(t.citation) + '</small></p>'
            ).join('');
            message += result.warnings.map((w) => '<p>' + esc(w) + '</p>').join('');
            guidance = '<p>Ask your plan to compare the bill with your explanation of benefits and confirm which protections apply.</p>';
          } else {
            message = coverage === 'other'
              ? 'Public programs have separate protections. Contact your program or the number on your coverage card.'
              : 'Explore guidance from the Centers for Medicare &amp; Medicaid Services (CMS) without entering bill details.';
          }
          links.push(sourceLink(BILLING_RIGHTS.insured, 'CMS insurance rights'));
          if (!coverage) links.push(sourceLink(BILLING_RIGHTS.selfPay, 'CMS self-pay rights'));
        }
        const output = '<div role="status" aria-atomic="true">' + message + '</div>' + guidance +
          '<div class="bf-source-links">' + links.join('') + '</div>' +
          '<div class="bf-date">Federal guidance reviewed ' + GUIDANCE_CHECKED_AT + ' · Check with CMS before acting.</div>';
        if (bfNsaOutEl.innerHTML !== output) bfNsaOutEl.innerHTML = output;
        return result;
      }

      function updateCoverage() {
        for (const [mode, group] of [['private', bfInsuredFields], ['self-pay', bfEstimateFields]]) {
          const inactive = bfCoverage.value !== mode;
          group.hidden = group.disabled = inactive;
          if (inactive) {
            for (const field of group.querySelectorAll('input')) {
              if (field.type === 'checkbox') field.checked = false;
              else field.value = '';
            }
          }
        }
      }

      function updateIdentityFields() {
        const hide = !bfIncludeDetails.checked;
        bfIdentity.hidden = bfIdentity.disabled = hide;
        if (hide) {
          bfPatientNameEl.value = bfAccountNumEl.value = bfServiceDateEl.value = '';
        }
      }

      function clearWorksheet(message = '') {
        for (const field of bfPanel.querySelectorAll('input')) {
          if (field.type === 'checkbox') field.checked = false;
          else field.value = '';
        }
        bfStateSel.value = bfCoverage.value = '';
        bfYearSel.value = DEFAULT_FPL_YEAR;
        updateCoverage();
        updateIdentityFields();
        bfPacketOutputEl.value = '';
        bfClearStatus.textContent = message;
      }

      function renderCharge(hospital, meta, record) {
        const procedure = {
          code: meta.code, label: meta.label,
          cash: record.cash_price, min: record.min_negotiated,
          max: record.max_negotiated, gross: record.gross_charge
        };
        const available = [procedure.cash, procedure.min, procedure.max, procedure.gross].some(Number.isFinite);
        bfBilledEl.disabled = bfConfirmCode.disabled = !available;
        document.getElementById('bf-charge-item').textContent = 'CPT ' + meta.code + ' · ' + meta.label;
        const label = 'I matched the code, hospital, service setting, units and included fees. Compare this charge and include it in my letter.';
        document.getElementById('bf-confirm-label').textContent = label;
        const audit = auditBillCharge({
          procedure, billedAmount: bfBilledEl.value, confirmedMatch: bfConfirmCode.checked
        });
        const metric = (label, value, delta) => {
          const difference = delta == null ? '' : delta === 0 ? 'Same amount' :
            'Your charge is ' + fmtMoney(Math.abs(delta)) + (delta > 0 ? ' higher' : ' lower');
          return '<div class="bf-mini-metric"><div class="bf-mini-label">' + label + '</div>' +
            '<div class="bf-mini-val">' + esc(fmtMoney(value) || 'Not recorded') + '</div>' +
            (difference ? '<div class="bf-delta">' + esc(difference) + '</div>' : '') + '</div>';
        };
        const prompt = !available
          ? 'No comparable prices are recorded for this code. Ask for an itemized statement.'
          : audit ? 'Comparing ' + fmtMoney(audit.billedAmount) + ' with published prices for CPT ' + meta.code + '.'
          : bfBilledEl.validity.badInput || (bfBilledEl.value && usdCents(bfBilledEl.value) === null)
            ? 'Check the amount. Use $0 or more with up to two decimal places.'
            : 'Enter a charge and confirm the match to compare it. You can skip this step.';
        const output =
          '<div role="status">' + esc(prompt) + '</div>' +
          '<div class="bf-audit-grid">' +
          metric('Cash price', procedure.cash, audit?.overCashDollars) +
          metric('Gross charge', procedure.gross, audit?.vsGrossDollars) +
          metric('Negotiated minimum', procedure.min, audit?.overMinDollars) +
          metric('Negotiated maximum', procedure.max, audit?.overMaxDollars) +
          '</div><div class="bf-date">' + sourceLink(hospital.source_url, 'Hospital price file') +
          ' · Atlas record ' + esc(hospital.record_date || 'undated') + '</div>';
        if (bfAuditOutEl.innerHTML !== output) bfAuditOutEl.innerHTML = output;
        return audit;
      }

      function renderBillFighter() {
        if (!bfAuditOutEl || !bfCharityOutEl || !bfNsaOutEl || !bfPacketOutputEl) return;
        const h = hospitalById.get(state.hospital);
        const meta = procByCode.get(state.cpt);
        if (!h || !meta) return;
        const context = h.hospital_id + ':' + meta.code;
        if (bfContext && bfContext !== context) {
          clearWorksheet('New selection. Previous entries cleared.');
        }
        bfContext = context;
        bfHospSel.value = h.hospital_id;
        bfProcSel.value = meta.code;
        bfPacketStatusEl.textContent = '';
        const policy = charityById.get(h.hospital_id) || {
          hospital_id: h.hospital_id, hospital_name: h.hospital_name,
          notes: 'Policy metadata pending verification.'
        };
        const audit = renderCharge(h, meta, h.procedures?.[meta.code] || {});
        renderAssistance(policy);
        const nsaResult = renderBillingRights();
        bfPacketOutputEl.value = generateDisputePacket({
          hospital: h, policy, audit, nsaResult,
          includeIdentifiers: bfIncludeDetails.checked,
          patientName: bfPatientNameEl.value, accountNumber: bfAccountNumEl.value,
          serviceDate: bfServiceDateEl.value
        });
      }

      function openBillFighter(hospitalId, cptCode) {
        if (hospitalId && hospitalById.has(hospitalId)) {
          state.hospital = hospitalId;
        }
        if (cptCode && procByCode.has(cptCode)) {
          state.cpt = cptCode;
        }
        state.view = 'bill-fighter';
        syncControlsFromState();
        renderSingle();
        renderCompare();
        renderBillFighter();
        clearLinkNotice();
        pushUrlState('push');
        const panelEl = document.getElementById('view-bill-fighter');
        if (panelEl && typeof panelEl.scrollIntoView === 'function') {
          bfHospSel?.focus({ preventScroll: true });
          const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
          panelEl.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'start' });
        }
      }

      function applyUrlFromWindow(replaceInvalid) {
        const search = typeof window !== 'undefined' ? (window.location?.search || '') : '';
        const hash = typeof window !== 'undefined' ? (window.location?.hash || '') : '';
        const parsed = parseAtlasState(search, hash, DATA);
        state = {
          view: parsed.view,
          cpt: parsed.cpt,
          hospital: parsed.hospital,
          hospitals: parsed.hospitals,
          city: parsed.city,
          metro: parsed.metro
        };
        syncControlsFromState();
        renderSingle();
        renderCompare();
        renderBillFighter();
        updateHeading();
        showLinkNotice(parsed);
        if (replaceInvalid && (parsed.hadUnknownParams || parsed.city || parsed.metro || (hash && hash.includes('=')))) {
          pushUrlState('replace');
        }
      }

      // Tabs
      tabs.forEach(([key, btnId], index) => {
        const btn = document.getElementById(btnId);
        if (!btn) return;
        btn.addEventListener('keydown', (event) => {
          const destination = {
            ArrowLeft: (index + tabs.length - 1) % tabs.length,
            ArrowRight: (index + 1) % tabs.length,
            Home: 0, End: tabs.length - 1
          }[event.key];
          if (!Number.isInteger(destination)) return;
          event.preventDefault();
          const target = document.getElementById(tabs[destination][1]);
          target.focus();
          target.click();
        });
        btn.addEventListener('click', () => {
          state.view = key;
          setActiveTab(key);
          if (key === 'bill-fighter') renderBillFighter();
          clearLinkNotice();
          pushUrlState('push');
        });
      });

      if (headerBfBtn) {
        headerBfBtn.addEventListener('click', () => {
          openBillFighter(state.hospital, state.cpt);
        });
      }

      const handleFightDelegation = (e) => {
        const target = e?.target?.closest ? e.target.closest('[data-fight-hospital]') : null;
        if (!target) return;
        const hId = target.getAttribute('data-fight-hospital');
        openBillFighter(hId, state.cpt);
      };
      if (singleCharityCtaEl) singleCharityCtaEl.addEventListener('click', handleFightDelegation);
      const cmpTbodyEl = document.getElementById('compare-tbody');
      if (cmpTbodyEl) cmpTbodyEl.addEventListener('click', handleFightDelegation);

      if (bfHospSel) {
        bfHospSel.addEventListener('change', () => {
          state.hospital = bfHospSel.value;
          hospSel.value = state.hospital;
          renderSingle();
          renderBillFighter();
          clearLinkNotice();
          pushUrlState('replace');
        });
      }

      if (bfProcSel) {
        bfProcSel.addEventListener('change', () => {
          state.cpt = bfProcSel.value;
          procSel.value = state.cpt;
          cmpSel.value = state.cpt;
          renderSingle();
          renderCompare();
          renderBillFighter();
          clearLinkNotice();
          pushUrlState('replace');
        });
      }

      function jumpToSection(target) {
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'start' });
      }

      if (bfIncludeDetails) {
        bfServiceDateEl.max = localCalendarDate();
        bfIncludeDetails.addEventListener('change', () => {
          updateIdentityFields();
          renderBillFighter();
        });
        bfPanel.querySelectorAll('[data-bf-jump]').forEach((button) => {
          button.addEventListener('click', () => jumpToSection(document.getElementById(button.dataset.bfJump)));
        });
        for (const id of ['bf-clear', 'bf-clear-letter']) {
          document.getElementById(id).addEventListener('click', () => {
            clearWorksheet('Entries cleared. The hospital and procedure remain selected.');
            renderBillFighter();
            if (id === 'bf-clear-letter') bfPacketStatusEl.textContent = 'Entries cleared.';
          });
        }
        // Prevent form history from restoring private values in a cached page.
        window.addEventListener('pagehide', () => {
          clearWorksheet();
          renderBillFighter();
        });
        bfPanel.addEventListener('input', () => { bfClearStatus.textContent = ''; });
        updateIdentityFields();
      }

      if (bfCoverage) {
        bfCoverage.addEventListener('change', () => {
          updateCoverage();
          renderBillFighter();
        });
        updateCoverage();
      }

      [
        bfBilledEl,
        bfConfirmCode,
        bfHouseholdEl,
        bfIncomeEl,
        bfStateSel,
        bfYearSel,
        bfNsaEmergencyEl,
        bfNsaAirEl,
        bfNsaOonEl,
        ...(bfEstimateFields?.querySelectorAll('input') || []),
        bfNsaWaiverEl,
        bfPatientNameEl,
        bfAccountNumEl,
        bfServiceDateEl
      ]
        .filter(Boolean)
        .forEach((el) => {
          el.addEventListener('input', renderBillFighter);
          el.addEventListener('change', renderBillFighter);
        });

      if (bfCopyPacketBtn) {
        bfCopyPacketBtn.addEventListener('click', async () => {
          const text = bfPacketOutputEl?.value || '';
          try {
            if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
              await navigator.clipboard.writeText(text);
              if (bfPacketStatusEl && bfPacketOutputEl.value === text) bfPacketStatusEl.textContent = 'Letter copied to your clipboard.';
              return;
            }
          } catch {
            // fallback status
          }
          if (bfPacketOutputEl?.value === text) {
            bfPacketOutputEl.focus();
            bfPacketOutputEl.select();
            if (bfPacketStatusEl) bfPacketStatusEl.textContent = 'Copy the selected letter using your device controls.';
          }
        });
      }

      if (bfDownloadPacketBtn) {
        bfDownloadPacketBtn.addEventListener('click', () => {
          const text = bfPacketOutputEl?.value || '';
          const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = 'billing-request.txt';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          if (bfPacketStatusEl) bfPacketStatusEl.textContent = 'Requested download of billing-request.txt.';
        });
      }

      hospSel.addEventListener('change', () => {
        state.hospital = hospSel.value;
        renderSingle();
        clearLinkNotice();
        pushUrlState('replace');
      });

      procSel.addEventListener('change', () => {
        state.cpt = procSel.value;
        cmpSel.value = state.cpt;
        renderSingle();
        renderCompare();
        clearLinkNotice();
        pushUrlState('replace');
      });

      cmpSel.addEventListener('change', () => {
        state.cpt = cmpSel.value;
        procSel.value = state.cpt;
        renderSingle();
        renderCompare();
        clearLinkNotice();
        pushUrlState('replace');
      });

      if (metroSel) {
        metroSel.addEventListener('change', () => {
          state.metro = metroSel.value;
          if (state.metro && state.city) {
            const hasCityInMetro = hospitals.some(
              (h) =>
                String(h.metro || '').toLowerCase() === state.metro.toLowerCase() &&
                String(h.city || '').toLowerCase() === state.city.toLowerCase()
            );
            if (!hasCityInMetro) {
              state.city = '';
              citySel.value = '';
            }
          }
          renderCompare();
          clearLinkNotice();
          pushUrlState('replace');
        });
      }

      citySel.addEventListener('change', () => {
        state.city = citySel.value;
        if (state.city && state.metro) {
          const hasCityInMetro = hospitals.some(
            (h) =>
              String(h.metro || '').toLowerCase() === state.metro.toLowerCase() &&
              String(h.city || '').toLowerCase() === state.city.toLowerCase()
          );
          if (!hasCityInMetro) {
            state.metro = '';
            if (metroSel) metroSel.value = '';
          }
        }
        renderCompare();
        clearLinkNotice();
        pushUrlState('replace');
      });

      pickerEl.addEventListener('change', () => {
        const checked = [];
        pickerEl.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
          if (cb.checked) checked.push(cb.value);
        });
        state.hospitals = checked;
        renderCompare();
        clearLinkNotice();
        pushUrlState('replace');
      });

      clearBtn.addEventListener('click', () => {
        state.metro = '';
        state.city = '';
        state.hospitals = [];
        syncControlsFromState();
        renderCompare();
        clearLinkNotice();
        pushUrlState('replace');
      });

      async function copyLink(shareUrl) {
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(shareUrl);
            shareStatusEl.textContent = 'Link copied.';
            return;
          }
        } catch {
          // fall through to showing the link
        }
        shareStatusEl.textContent = 'Copy this link: ' + shareUrl;
      }

      copyShareBtn.addEventListener('click', async () => {
        const shareUrl = shareUrlForState();
        pushUrlState('replace');
        await copyLink(shareUrl);
      });

      if (shareNativeBtn) {
        shareNativeBtn.addEventListener('click', async () => {
          const shareUrl = shareUrlForState();
          pushUrlState('replace');
          if (!canShare) {
            await copyLink(shareUrl);
            return;
          }
          try {
            const text = state.view === 'bill-fighter' ? 'Open a blank bill worksheet' : headingEl?.textContent || document.title;
            await navigator.share({ title: document.title, text, url: shareUrl });
            shareStatusEl.textContent = '';
          } catch (err) {
            if (err && err.name === 'AbortError') return;
            await copyLink(shareUrl);
          }
        });
      }

      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('popstate', () => {
          applyUrlFromWindow(false);
        });
      }

      applyUrlFromWindow(true);
      renderCoverage();
    })();
  </script>
</body>
</html>
`;

fs.writeFileSync(path.resolve('index.html'), html, 'utf8');
console.log(
  `Built data/all.ndjson (${hospitals.length} records), data/index.json, data/hospitals/index.json, ${hospitals.length} thumbs/*.svg, datapackage.json, and index.html (${Buffer.byteLength(html, 'utf8')} bytes).`
);
