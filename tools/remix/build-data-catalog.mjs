// Build catalog.json, data.ndjson and data.csv for a data-atlas project
// (schema: loopfunder-data-catalog-v1).
//
//   node tools/remix/fetch-desk-credits.mjs --out _site/credits.json
//   node tools/remix/build-data-catalog.mjs --site _site --credits _site/credits.json --out _site/catalog.json
//
// Supports both factory slot directories (<catalog>/<id>/<probeFile>) and flat record folders
// (<recordDir>/<id>.json, as used by hospital-prices under data/hospitals/).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertCleanMaker, assertCreditMatchesMaker, CATALOG_DIR, creditRequired, findThumbnail, gitCommit, isMainModule,
  LICENCE, loadDeskCredits, PIECE_ID, pieceCredit, PROJECT, PROJECT_SLUG, PROJECT_TITLE, readGitIdentityNames,
  REPO_URL, resolveMakerFromMeta, sha256, SITE_BASE, stableStringify,
} from './lib.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PROBE_FILE = PROJECT.probe_file ?? 'data.json';
const RECORD_DIR = PROJECT.record_dir ?? null;

function fileEntry(rel, abs, served, baseUrl) {
  const buf = readFileSync(abs);
  return { path: rel, url: served ? `${baseUrl}${rel}` : undefined, bytes: buf.length, sha256: sha256(buf) };
}

function canonicalOneLine(value) {
  return JSON.stringify(JSON.parse(stableStringify(value)));
}

function csvCell(raw) {
  if (raw === null || raw === undefined) return '';
  const str = typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
  if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

export function discoverRecords(root) {
  const found = [];
  if (RECORD_DIR && existsSync(join(root, RECORD_DIR))) {
    for (const name of readdirSync(join(root, RECORD_DIR)).sort()) {
      if (!name.endsWith('.json') || name === 'index.json') continue;
      const id = name.slice(0, -5);
      if (!PIECE_ID.test(id)) continue;
      const rel = `${RECORD_DIR}/${name}`;
      if (statSync(join(root, rel)).isFile()) found.push({ id, rel });
    }
    return found;
  }
  const baseDir = join(root, CATALOG_DIR);
  if (!existsSync(baseDir)) return found;
  for (const name of readdirSync(baseDir).sort()) {
    const abs = join(baseDir, name);
    if (!PIECE_ID.test(name)) continue;
    if (statSync(abs).isDirectory() && existsSync(join(abs, PROBE_FILE))) {
      found.push({ id: name, rel: `${CATALOG_DIR}/${name}/${PROBE_FILE}` });
    }
  }
  return found;
}

function flattenForCsv(id, doc) {
  const row = { id };
  for (const key of Object.keys(doc).sort()) {
    const val = doc[key];
    if (val === null || typeof val !== 'object') {
      row[key] = val;
    } else if (Array.isArray(val)) {
      row[`${key}_count`] = val.length;
    } else {
      row[`${key}_keys`] = Object.keys(val).length;
    }
  }
  return row;
}

function buildCsv(rows) {
  if (rows.length === 0) return 'id\n';
  const colSet = new Set(['id']);
  for (const row of rows) {
    for (const k of Object.keys(row)) colSet.add(k);
  }
  const cols = ['id', ...[...colSet].filter((k) => k !== 'id').sort()];
  const lines = [cols.map(csvCell).join(',')];
  for (const row of rows) lines.push(cols.map((c) => csvCell(row[c])).join(','));
  return `${lines.join('\n')}\n`;
}

export function buildDataCatalog({
  root = ROOT,
  siteDir,
  commit,
  baseUrl = SITE_BASE,
  releaseRoot = undefined,
  credits = null,
  creditsPath = null,
  allowUnverifiedMakers = false,
}) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('commit must be a full 40-character sha');
  const discovered = discoverRecords(root);
  const indexPath = join(root, CATALOG_DIR, 'index.json');
  const index = existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, 'utf8')) : null;
  const indexById = new Map();
  for (const item of index?.items ?? index?.slots ?? []) {
    if (typeof item?.id === 'string') indexById.set(item.id, item);
  }

  const creditsMap = credits instanceof Map ? credits : loadDeskCredits(root, creditsPath);
  const gitNames = allowUnverifiedMakers ? [] : readGitIdentityNames(root);

  const ndjsonLines = [];
  const csvRows = [];

  const records = discovered.map(({ id, rel }) => {
    const abs = join(root, rel);
    const doc = JSON.parse(readFileSync(abs, 'utf8'));
    const idx = indexById.get(id) ?? null;
    const licence = doc.licence ?? idx?.licence ?? LICENCE.allowed[0];
    const deskCredit = creditsMap.get(id) ?? null;
    const maker = deskCredit?.maker ?? idx?.builder ?? idx?.handle ?? resolveMakerFromMeta(doc) ?? null;
    const verifiedDeskMaker = Boolean(deskCredit?.maker);
    const makers = deskCredit?.makers?.length
      ? deskCredit.makers
      : (Array.isArray(idx?.makers) && idx.makers.length ? idx.makers : (maker ? [maker] : []));
    if (!allowUnverifiedMakers) {
      assertCleanMaker(maker, { gitNames, verifiedDeskMaker, context: id });
      for (const h of makers) {
        assertCleanMaker(h, { gitNames, verifiedDeskMaker, context: id });
      }
    }
    const title = doc.hospital_name ?? doc.title ?? idx?.hospital_name ?? idx?.title ?? id;
    const credit = pieceCredit({ title, maker, projectTitle: PROJECT_TITLE, licence });
    assertCreditMatchesMaker({ maker, credit, context: id });

    ndjsonLines.push(canonicalOneLine({ id, ...doc }));
    csvRows.push(flattenForCsv(id, doc));

    const agreement = PROJECT.agree && PROJECT.agree > 1
      ? {
          required: PROJECT.agree,
          status: idx?.agreement_status ?? 'verified',
          count: Number.isSafeInteger(idx?.agreement_count) ? idx.agreement_count : PROJECT.agree,
        }
      : undefined;

    const city = doc.city ?? idx?.city ?? null;
    const state = doc.state ?? idx?.state ?? null;
    const metro = doc.metro ?? idx?.metro ?? null;
    const address = doc.address ?? idx?.address ?? null;

    return {
      id,
      title,
      ...(city ? { city } : {}),
      ...(state ? { state } : {}),
      ...(metro ? { metro } : {}),
      ...(address ? { address } : {}),
      maker,
      makers,
      licence,
      credit,
      credit_required: creditRequired(licence),
      agreement,
      source_sha256: doc.source_sha256 ?? idx?.source_sha256,
      files: {
        json: fileEntry(rel, abs, true, baseUrl),
      },
      thumbnail: findThumbnail({ root, siteDir, id, preview: idx?.preview, baseUrl }),
    };
  });

  const ndjsonText = ndjsonLines.length ? `${ndjsonLines.join('\n')}\n` : '';
  const csvText = buildCsv(csvRows);
  const exportsObj = {};

  if (siteDir) {
    mkdirSync(siteDir, { recursive: true });
    const ndjsonAbs = join(siteDir, 'data.ndjson');
    const csvAbs = join(siteDir, 'data.csv');
    writeFileSync(ndjsonAbs, ndjsonText, 'utf8');
    writeFileSync(csvAbs, csvText, 'utf8');
    exportsObj.ndjson = fileEntry('data.ndjson', ndjsonAbs, true, baseUrl);
    exportsObj.csv = fileEntry('data.csv', csvAbs, true, baseUrl);
  } else {
    exportsObj.ndjson = { path: 'data.ndjson', bytes: Buffer.byteLength(ndjsonText, 'utf8'), sha256: sha256(Buffer.from(ndjsonText, 'utf8')) };
    exportsObj.csv = { path: 'data.csv', bytes: Buffer.byteLength(csvText, 'utf8'), sha256: sha256(Buffer.from(csvText, 'utf8')) };
  }

  const dpAbs = [siteDir && join(siteDir, 'datapackage.json'), join(root, 'datapackage.json')].filter(Boolean).find((p) => existsSync(p));
  if (dpAbs) {
    exportsObj.datapackage = fileEntry('datapackage.json', dpAbs, Boolean(siteDir && existsSync(join(siteDir, 'datapackage.json'))), baseUrl);
  }

  const ccRel = 'data/charity-care.json';
  const ccAbs = [siteDir && join(siteDir, ccRel), join(root, ccRel)].filter(Boolean).find((p) => existsSync(p));
  if (ccAbs) {
    exportsObj.charity_care = fileEntry(ccRel, ccAbs, Boolean(siteDir && existsSync(join(siteDir, ccRel))), baseUrl);
  }

  const deskItemsDir = join(root, 'desk/items');
  const slots = existsSync(deskItemsDir)
    ? readdirSync(deskItemsDir).filter((n) => n.endsWith('.json')).length
    : records.length;

  const hasData = records.length > 0;
  const formats = {
    json: { media_type: 'application/json', note: 'canonical sorted-key JSON per record', present: hasData, served: hasData },
    ndjson: { media_type: 'application/x-ndjson', note: 'newline-delimited JSON containing every verified record', present: true, served: Boolean(siteDir) },
    csv: { media_type: 'text/csv', note: 'deterministic RFC 4180 CSV summary of every verified record', present: true, served: Boolean(siteDir) },
  };

  return {
    schema: 'loopfunder-data-catalog-v1',
    project: { slug: PROJECT_SLUG, title: PROJECT_TITLE, site: baseUrl },
    commit,
    base_url: baseUrl,
    ...(releaseRoot ? { release_root: releaseRoot } : {}),
    licence: {
      assets: LICENCE.assets,
      code: LICENCE.code,
      credit: LICENCE.credit,
      summary: LICENCE.summary,
      credit_line: LICENCE.credit_line,
    },
    harm_notice: PROJECT.harm_notice ?? undefined,
    counts: { records: records.length, slots: Math.max(slots, records.length) },
    formats,
    exports: exportsObj,
    links: {
      catalog: `${baseUrl}catalog.json`,
      use: `${baseUrl}use.txt`,
      release: `${REPO_URL}/releases/latest`,
      repo: REPO_URL,
      issues: `${REPO_URL}/issues/new`,
    },
    records,
  };
}

export const dataCatalogText = (catalog) => stableStringify(catalog);

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
  try {
    const out = resolve(opt('--out', join(ROOT, 'catalog.json')));
    const siteDir = opt('--site') ? resolve(opt('--site')) : dirname(out);
    const catalog = buildDataCatalog({
      root: ROOT,
      siteDir,
      commit: opt('--commit') ?? gitCommit(ROOT),
      baseUrl: opt('--base', SITE_BASE),
      releaseRoot: opt('--release-root', undefined),
      creditsPath: opt('--credits', null),
      allowUnverifiedMakers: argv.includes('--allow-unverified-makers'),
    });
    const text = dataCatalogText(catalog);
    if (argv.includes('--check')) {
      const current = existsSync(out) ? readFileSync(out, 'utf8') : '';
      if (current !== text) throw new Error(`${out} is not current: rebuild it`);
      console.log(`DATA CATALOG CURRENT: ${out}`);
    } else {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, text);
      console.log(`DATA CATALOG OK: ${catalog.counts.records} records into ${out}`);
    }
  } catch (error) {
    console.error(`DATA CATALOG FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
