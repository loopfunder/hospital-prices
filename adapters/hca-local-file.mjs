#!/usr/bin/env node
/**
 * Adapter: HCA Healthcare / St. David's HealthCare Local-File Extractor (hca-local-file)
 *
 * St. David's HealthCare (`www.stdavids.com`) and HCA Healthcare (`www.hcahealthcare.com`)
 * place an automated HTTP 429 anti-bot challenge (`x-vercel-mitigated: challenge`) in front
 * of `/cms-hpt.txt` and their pricing transparency pages, and serve Azure Blob Storage MRF
 * URLs with ephemeral per-session SAS tokens.
 *
 * This adapter NEVER contacts `stdavids.com` or `hcahealthcare.com` and NEVER attempts to
 * solve or bypass any anti-bot gate. Instead, a contributor who downloads the official HCA
 * CMS v2.0/v3.0 MRF (JSON, CSV, or ZIP) in their own browser can run this adapter locally
 * via `--local-file` to produce a deterministic, canonical `prices.json`.
 *
 * Usage:
 *   node adapters/hca-local-file.mjs \
 *     --local-file /path/to/downloaded_standardcharges.json \
 *     --slot desk/items/st-davids-medical-center.json \
 *     [--source-url https://www.stdavids.com/.../standardcharges.json] \
 *     [--out data/hospitals/st-davids-medical-center.json] [--stats]
 */

import fs from 'node:fs';
import { extractFromFile } from '../tools/extract.mjs';

export const name = 'hca-local-file';

export const description =
  'Offline local-file extractor for user-downloaded HCA / St. David\'s CMS MRF files (never fetches gated hosts).';

export const localFileOnly = true;

/**
 * Strip ephemeral query parameters (such as Azure Blob SAS tokens) from a URL
 * so short-lived signatures are never written into canonical `prices.json`.
 */
export function sanitizeSourceUrl(rawUrl) {
  const u = new URL(rawUrl);
  if (u.protocol !== 'https:') {
    throw new Error(`HCA local-file source URL must use https:, got "${u.protocol}"`);
  }
  u.search = '';
  u.hash = '';
  return u.toString();
}

export function createExtractorOptions() {
  return {
    // HCA JSON/CSV files use standard CMS v2.0/v3.0 structure; prefer facility billing_class
    // when both facility and professional lines are present.
    preferFacilityBillingClass: true
  };
}

export async function extractHcaLocalFile({ localFile, slot, hospitalId, hospitalName, city, address, sourceUrl }) {
  if (!localFile) {
    throw new Error(
      'hca-local-file requires --local-file <path>. Automated fetching from www.stdavids.com / www.hcahealthcare.com is disabled because those hosts are gated by an anti-bot challenge.'
    );
  }
  if (!fs.existsSync(localFile)) {
    throw new Error(`Local MRF file not found: ${localFile}`);
  }

  const resolvedId = hospitalId || slot?.id;
  const resolvedName = hospitalName || slot?.hospital_name;
  const resolvedCity = city ?? slot?.city ?? null;
  const resolvedAddress = address ?? slot?.address ?? null;
  const rawSourceUrl = sourceUrl || slot?.mrf_url || slot?.source_page_url;
  if (!resolvedId || !rawSourceUrl) {
    throw new Error('Both hospital id and source URL (via --slot or --source-url) are required');
  }

  const cleanUrl = sanitizeSourceUrl(rawSourceUrl);
  return extractFromFile(localFile, {
    hospitalId: resolvedId,
    hospitalName: resolvedName,
    city: resolvedCity,
    address: resolvedAddress,
    sourceUrl: cleanUrl,
    ...createExtractorOptions()
  });
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--local-file' || a === '--file') args.localFile = argv[++i];
    else if (a === '--slot') args.slot = argv[++i];
    else if (a === '--source-url' || a === '--url') args.sourceUrl = argv[++i];
    else if (a === '--id') args.id = argv[++i];
    else if (a === '--name') args.name = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--stats') args.stats = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.localFile) {
    console.error(
      'Usage:\n' +
        '  node adapters/hca-local-file.mjs --local-file <downloaded_mrf.(json|csv|zip)> --slot desk/items/<id>.json [--source-url <https_url>] [--out <path>] [--stats]'
    );
    process.exit(args.help ? 0 : 1);
  }
  const slot = args.slot ? JSON.parse(fs.readFileSync(args.slot, 'utf8')) : null;
  const result = await extractHcaLocalFile({
    localFile: args.localFile,
    slot,
    hospitalId: args.id,
    hospitalName: args.name,
    sourceUrl: args.sourceUrl
  });
  if (args.out) {
    fs.writeFileSync(args.out, result.canonical, 'utf8');
  } else {
    process.stdout.write(result.canonical);
  }
  if (args.stats) {
    console.error(JSON.stringify(result.stats, null, 2));
  }
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${fs.realpathSync(process.argv[1])}`).href;
if (isMain) {
  main().catch((err) => {
    console.error(`hca-local-file error: ${err.message}`);
    process.exit(1);
  });
}
