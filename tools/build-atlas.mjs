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

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PROCEDURES } from './procedures.mjs';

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
  const cityState =
    h.slot.city && h.slot.state
      ? `${h.slot.city}, ${h.slot.state}`.toUpperCase()
      : 'AUSTIN, TX';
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

const hospitals = hospitalFiles
  .map((f) => {
    const raw = fs.readFileSync(path.join(dataDir, f));
    const data = JSON.parse(raw.toString('utf8'));
    const slot = slotsById.get(data.hospital_id) || {};
    return {
      file: `data/hospitals/${f}`,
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
  metro: 'Austin-Round Rock-San Marcos, TX',
  items: [...hospitals]
    .sort((a, b) => a.data.hospital_id.localeCompare(b.data.hospital_id, 'en'))
    .map((h) => ({
      id: h.data.hospital_id,
      hospital_name: h.data.hospital_name,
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
  name: 'austin-tx-hospital-prices',
  title: 'Austin, TX Hospital Price Atlas',
  description:
    'Canonical, byte-deterministic extractions of 10 common hospital CPT procedures from official CMS 45 CFR Part 180 hospital Machine-Readable Files (MRFs) in the Austin-Round Rock-San Marcos, TX metro area. Published by each hospital; not a bill, quote or estimate of what you pay.',
  version: '0.2.0',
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

// 5. Build self-contained index.html with all real Austin hospital data embedded
const nonExtractedSlots = allSlots
  .filter((s) => !extractedIds.has(s.id))
  .sort((a, b) => a.hospital_name.localeCompare(b.hospital_name, 'en'));

const embeddedPayload = {
  metro: 'Austin–Round Rock–San Marcos, TX',
  notice: 'Published by the hospital; not a bill, quote or estimate of what you pay.',
  corrections_contact: 'corrections@loopfunder.com',
  procedures: PROCEDURES,
  hospitals: hospitals.map((h) => ({
    ...h.data,
    address: h.slot.address || '',
    city: h.slot.city || '',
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
    canonical_bytes: h.bytes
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

// Safe JSON embedding in <script>
const safeJson = JSON.stringify(embeddedPayload).replace(/</g, '\\u003c');

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Austin, TX Hospital Price Atlas — Compare Real Published Hospital Prices</title>
  <link rel="icon" href="./favicon.svg" type="image/svg+xml" />
  <link rel="canonical" href="https://loopfunder.github.io/hospital-prices/" />
  <meta name="description" content="Compare published cash and insurance-negotiated hospital prices across Austin, TX for 10 common procedures — listed alphabetically with direct links to each hospital's official price file." />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="Loopfunder" />
  <meta property="og:url" content="https://loopfunder.github.io/hospital-prices/" />
  <meta property="og:title" content="Compare Real Hospital Prices in Austin, TX" />
  <meta property="og:description" content="11 Austin-area hospitals listed alphabetically with real published cash and insurance-negotiated prices and direct links to each hospital's official price file." />
  <meta property="og:image" content="https://loopfunder.github.io/hospital-prices/shots/world.jpg" />
  <meta property="og:image:width" content="1600" />
  <meta property="og:image:height" content="1000" />
  <meta property="og:image:alt" content="Compare Real Hospital Prices in Austin, TX — real published price ranges across 11 Austin-area hospitals." />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="Compare Real Hospital Prices in Austin, TX" />
  <meta name="twitter:description" content="11 Austin-area hospitals listed alphabetically with real published cash and insurance-negotiated prices and direct links to each hospital's official price file." />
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
    @media (max-width: 600px) {
      header { padding: 18px 14px 16px; }
      main { padding: 16px 14px 36px; }
      .panel { padding: 14px; }
      h1 { font-size: 23px; }
      th, td { padding: 9px 8px; font-size: 13px; }
    }
  </style>
</head>
<body>
  <header>
    <div class="wrap">
      <div class="eyebrow">45 CFR Part 180 · Austin–Round Rock–San Marcos, TX · <a href="https://loopfunder.com/help-build/hospital-prices" style="color:inherit;text-decoration:underline;">Loopfunder Help Build ↗</a></div>
      <h1>Austin, TX Hospital Price Atlas</h1>
      <p class="subtitle">
        Compare published cash and insurance-negotiated hospital prices across Austin, TX for 10 common procedures — listed alphabetically with direct links to each hospital's official price file.
      </p>
      <div class="notice-banner" role="note">
        Published by the hospital; not a bill, quote or estimate of what you pay.
      </div>
    </div>
  </header>

  <main>
    <div class="wrap">
      <div class="tabs" role="tablist" aria-label="Lookup views">
        <button class="tab-btn" role="tab" id="tab-single" aria-selected="true" aria-controls="view-single">
          Single Hospital Lookup
        </button>
        <button class="tab-btn" role="tab" id="tab-compare" aria-selected="false" aria-controls="view-compare">
          Side-by-Side (Alphabetical)
        </button>
        <button class="tab-btn" role="tab" id="tab-coverage" aria-selected="false" aria-controls="view-coverage">
          Austin Coverage &amp; Adapters
        </button>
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
        </div>

        <div id="single-provenance" class="provenance"></div>
      </section>

      <!-- VIEW 2: Alphabetical side-by-side by procedure -->
      <section id="view-compare" class="panel hidden" role="tabpanel" aria-labelledby="tab-compare">
        <div class="controls">
          <div>
            <label for="compare-procedure-select">Procedure (10 common CPT codes)</label>
            <select id="compare-procedure-select"></select>
          </div>
        </div>

        <div id="compare-proc-summary" class="proc-summary"></div>

        <div class="inline-notice">
          Published by the hospital; not a bill, quote or estimate of what you pay.
          Hospitals are ordered strictly alphabetically (A–Z). Missing cells indicate the hospital omitted that field or service from its published CMS file.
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
                <th>Official MRF &amp; SHA-256</th>
              </tr>
            </thead>
            <tbody id="compare-tbody"></tbody>
          </table>
        </div>
      </section>

      <!-- VIEW 3: Texas coverage & adapter ledger -->
      <section id="view-coverage" class="panel hidden" role="tabpanel" aria-labelledby="tab-coverage">
        <h2 style="margin-top:0; font-size:18px;">Texas Coverage, Adapters &amp; Open Wave-3 Slots</h2>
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
      const DATA = JSON.parse(document.getElementById('atlas-data').textContent);
      const hospitals = [...DATA.hospitals].sort((a, b) => a.hospital_name.localeCompare(b.hospital_name, 'en'));
      const procedures = DATA.procedures;
      const procByCode = new Map(procedures.map((p) => [p.code, p]));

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

      // Populate dropdowns
      const hospSel = document.getElementById('hospital-select');
      const procSel = document.getElementById('procedure-select');
      const cmpSel = document.getElementById('compare-procedure-select');

      hospitals.forEach((h, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = h.hospital_name;
        hospSel.appendChild(opt);
      });

      procedures.forEach((p) => {
        const label = 'CPT ' + p.code + ' — ' + p.label + ' (' + p.category + ')';
        [procSel, cmpSel].forEach((sel) => {
          const opt = document.createElement('option');
          opt.value = p.code;
          opt.textContent = label;
          sel.appendChild(opt);
        });
      });

      // Default to Brain MRI (70551) — widely published across acute & specialty hospitals
      procSel.value = '70551';
      cmpSel.value = '70551';

      function renderSingle() {
        const h = hospitals[Number(hospSel.value) || 0];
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

        document.getElementById('single-metrics').innerHTML = cards
          .map(
            (c) =>
              '<div class="metric">' +
              '<div class="metric-label">' + esc(c.label) + '</div>' +
              '<div class="metric-value' + (c.value === null ? ' missing' : '') + '">' +
              esc(c.value === null ? c.missing : c.value) +
              '</div></div>'
          )
          .join('');

        const hostSummary = h.mrf_host
          ? '<code>' + esc(h.registered_domain) + '</code> → CDN <code>' + esc(h.mrf_host) + '</code> (verified via ' + esc(h.mrf_host_verified_via) + ')'
          : '<code>' + esc(h.registered_domain) + '</code>';

        document.getElementById('single-provenance').innerHTML =
          '<div><strong>Facility:</strong> ' + esc(h.hospital_name) + (h.address ? ' — ' + esc(h.address) : '') + '</div>' +
          '<div><strong>Official Hospital MRF File:</strong> <a href="' + esc(h.source_url) + '" target="_blank" rel="noopener noreferrer">' + esc(h.source_url) + '</a></div>' +
          (h.source_page_url
            ? '<div><strong>Hospital Transparency Page:</strong> <a href="' + esc(h.source_page_url) + '" target="_blank" rel="noopener noreferrer">' + esc(h.source_page_url) + '</a></div>'
            : '') +
          '<div><strong>Source File Size &amp; Schema:</strong> ' + esc(fmtBytes(h.source_bytes)) + ' (' + h.source_bytes.toLocaleString('en-US') + ' bytes) · CMS Template v' + esc(h.template_version) + ' · Domain verified: ' + hostSummary + '</div>' +
          (h.adapter
            ? '<div><strong>Adapter:</strong> <code>adapters/' + esc(h.adapter) + '.mjs</code>' + (h.adapter_notes ? ' — ' + esc(h.adapter_notes) : '') + '</div>'
            : '') +
          '<div><strong>Source MRF SHA-256:</strong> <span class="hash">' + esc(h.source_sha256) + '</span></div>' +
          '<div><strong>Canonical prices.json SHA-256:</strong> <span class="hash">' + esc(h.canonical_sha256) + '</span> (' + h.canonical_bytes + ' bytes)</div>';
      }

      function renderCompare() {
        const code = cmpSel.value;
        const meta = procByCode.get(code);

        document.getElementById('compare-proc-summary').innerHTML =
          '<span class="proc-code">CPT ' + esc(meta.code) + '</span>' +
          '<strong>' + esc(meta.label) + '</strong> · ' + esc(meta.category) +
          '<div style="color:var(--ink-muted);margin-top:4px;">' + esc(meta.description) + '</div>';

        const tbody = document.getElementById('compare-tbody');
        tbody.innerHTML = hospitals
          .map((h) => {
            const r = h.procedures[code];
            const cell = (v) =>
              v === null
                ? '<span style="color:var(--ink-muted);font-size:12px;">Not published</span>'
                : esc(fmtMoney(v));
            return (
              '<tr>' +
              '<td><strong>' + esc(h.hospital_name) + '</strong><div style="font-size:12px;color:var(--ink-muted);">' + esc(h.address) + '</div></td>' +
              '<td class="num">' + cell(r.gross_charge) + '</td>' +
              '<td class="num">' + cell(r.cash_price) + '</td>' +
              '<td class="num">' + cell(r.min_negotiated) + '</td>' +
              '<td class="num">' + cell(r.max_negotiated) + '</td>' +
              '<td class="num">' + esc(String(r.payer_rate_count)) + '</td>' +
              '<td><a href="' + esc(h.source_url) + '" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-size:12px;">Official MRF (v' + esc(h.template_version) + ')</a>' +
              '<div style="margin-top:4px;"><span class="hash" title="' + esc(h.source_sha256) + '">' + esc(h.source_sha256.slice(0, 16)) + '…</span></div></td>' +
              '</tr>'
            );
          })
          .join('');
      }

      function renderCoverage() {
        const openSlots = DATA.non_extracted.filter((s) => s.status === 'open');
        const calloutEl = document.getElementById('open-slots-callout');
        if (calloutEl) {
          if (openSlots.length > 0) {
            calloutEl.innerHTML =
              '<strong>Wave-3 Texas Expansion Open:</strong> ' +
              esc(String(openSlots.length)) +
              ' live-verified Texas hospitals across Greater Austin, San Antonio, Dallas–Fort Worth, and Houston are open for blind-agreed extraction on ' +
              '<a href="https://loopfunder.com/help-build/hospital-prices" style="color:#0f6b64;font-weight:600;">loopfunder.com/help-build/hospital-prices ↗</a>.';
            calloutEl.classList.remove('hidden');
          } else {
            calloutEl.classList.add('hidden');
          }
        }

        const rows = [
          ...hospitals.map((h) => ({
            name: h.hospital_name,
            address: h.address,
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
            status: s.status === 'open' ? 'open (wave 3)' : s.status,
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

      // Tabs
      const tabs = [
        ['tab-single', 'view-single'],
        ['tab-compare', 'view-compare'],
        ['tab-coverage', 'view-coverage']
      ];
      tabs.forEach(([btnId, panelId]) => {
        document.getElementById(btnId).addEventListener('click', () => {
          tabs.forEach(([b, p]) => {
            const active = b === btnId;
            document.getElementById(b).setAttribute('aria-selected', active ? 'true' : 'false');
            document.getElementById(p).classList.toggle('hidden', !active);
          });
        });
      });

      hospSel.addEventListener('change', renderSingle);
      procSel.addEventListener('change', renderSingle);
      cmpSel.addEventListener('change', renderCompare);

      renderSingle();
      renderCompare();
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
