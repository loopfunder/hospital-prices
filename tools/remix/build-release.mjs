// Build the release bundle: dist/<slug>-<commit12>.zip (+ .sha256)
//
//   node tools/remix/build-release.mjs
//   node tools/remix/build-release.mjs --out dist --credits desk/credits.json
//
// The zip holds one top-level folder (<slug>-<commit12>/) containing catalog.json,
// CREDITS.txt, use.txt, LICENSE, data.ndjson, data.csv, datapackage.json, data/*,
// and thumbs/*.svg. Entries are sorted and carry a fixed DOS date (1980-01-01),
// so the same commit gives a deterministic zip archive.
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { buildDataCatalog, dataCatalogText, discoverRecords } from './build-data-catalog.mjs';
import {
  assertCleanMaker, assertCreditMatchesMaker, gitCommit, isMainModule, LICENCE,
  PROJECT_SLUG, PROJECT_TITLE, sha256,
} from './lib.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DOS_DATE_1980_01_01 = (0 << 9) | (1 << 5) | 1;

export function creditsText(catalog) {
  const lines = [
    `${PROJECT_TITLE}: credits`,
    `Built from commit ${catalog.commit}`,
    '',
    ...(LICENCE.credits_intro ?? []),
    '',
    `  ${LICENCE.credit_line}`,
    '',
    'Records and their makers (verified against the Desk credit ledger):',
    '',
  ];
  for (const r of catalog.records) {
    assertCleanMaker(r.maker, { verifiedDeskMaker: true, context: r.id });
    assertCreditMatchesMaker({ maker: r.maker, credit: r.credit, context: r.id });
    lines.push(`  ${r.id}  ${r.title}  by ${r.maker}  (${r.licence})`);
  }
  lines.push('', `The code in the repository is ${LICENCE.code} (see LICENSE).`, `Repository: ${catalog.links.repo}`, '');
  return lines.join('\n');
}

function walk(dir, prefix = '') {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(abs).isDirectory()) out.push(...walk(abs, rel));
    else out.push(rel);
  }
  return out;
}

export function writeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(DOS_DATE_1980_01_01, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(DOS_DATE_1980_01_01, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, packed);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

export function readZipEntries(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('no end of central directory');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory entry');
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localAt = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const dataAt = localAt + 30 + buf.readUInt16LE(localAt + 26) + buf.readUInt16LE(localAt + 28);
    const raw = buf.subarray(dataAt, dataAt + csize);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    if (crc32(data) !== crc) throw new Error(`crc mismatch in ${name}`);
    entries.push({ name, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function copyIfExists(src, dest) {
  if (!existsSync(src)) return false;
  mkdirSync(join(dest, '..'), { recursive: true });
  copyFileSync(src, dest);
  return true;
}

export function buildRelease({
  root = ROOT,
  outDir = join(ROOT, 'dist'),
  commit,
  credits = null,
  creditsPath = null,
  allowUnverifiedMakers = false,
} = {}) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('commit must be a full 40-character sha');
  const name = `${PROJECT_SLUG}-${commit.slice(0, 12)}`;
  const resolvedOut = resolve(outDir);
  const stage = join(resolvedOut, name);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });

  // Copy verified hospital records and data artifacts
  const records = discoverRecords(root);
  for (const { rel } of records) {
    copyIfExists(join(root, rel), join(stage, rel));
  }
  const useSrc = join(root, 'use.txt');
  if (!existsSync(useSrc)) {
    throw new Error('missing required use.txt');
  }
  copyFileSync(useSrc, join(stage, 'use.txt'));

  for (const rel of [
    'data/index.json',
    'data/hospitals/index.json',
    'data/all.ndjson',
    'data/procedures.json',
    'data/charity-care.json',
    'datapackage.json',
    ...(LICENCE.files ?? ['LICENSE']),
  ]) {
    copyIfExists(join(root, rel), join(stage, rel));
  }

  const ccDir = join(root, 'data/charity-care');
  if (existsSync(ccDir)) {
    for (const f of readdirSync(ccDir).filter((n) => n.endsWith('.json')).sort()) {
      copyIfExists(join(ccDir, f), join(stage, 'data/charity-care', f));
    }
  }

  // Copy SVG/raster thumbnails for built records
  const thumbsDir = join(root, 'thumbs');
  if (existsSync(thumbsDir)) {
    for (const f of readdirSync(thumbsDir).sort()) {
      if (/^slot-/.test(f)) continue;
      if (/\.(?:svg|jpg|jpeg|png|webp)$/i.test(f)) {
        copyIfExists(join(thumbsDir, f), join(stage, 'thumbs', f));
      }
    }
  }

  // Build catalog.json, data.ndjson, and data.csv directly inside stage
  const catalog = buildDataCatalog({
    root,
    siteDir: stage,
    commit,
    releaseRoot: `${name}/`,
    credits,
    creditsPath,
    allowUnverifiedMakers,
  });
  writeFileSync(join(stage, 'catalog.json'), dataCatalogText(catalog), 'utf8');
  writeFileSync(join(stage, 'CREDITS.txt'), creditsText(catalog), 'utf8');

  const zip = writeZip(
    walk(stage).map((rel) => ({
      name: `${name}/${rel}`,
      data: readFileSync(join(stage, rel)),
    }))
  );
  const zipPath = join(resolvedOut, `${name}.zip`);
  const sha256Path = `${zipPath}.sha256`;
  writeFileSync(zipPath, zip);
  writeFileSync(sha256Path, `${sha256(zip)}  ${name}.zip\n`, 'utf8');

  return { zipPath, sha256Path, stage, catalog };
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (flag, fallback) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : fallback; };
  try {
    const { zipPath, sha256Path, catalog } = buildRelease({
      root: ROOT,
      outDir: resolve(opt('--out', join(ROOT, 'dist'))),
      commit: opt('--commit') ?? gitCommit(ROOT),
      creditsPath: opt('--credits', null),
      allowUnverifiedMakers: argv.includes('--allow-unverified-makers'),
    });
    console.log(
      `RELEASE OK: ${zipPath} (${statSync(zipPath).size} bytes, ${catalog.counts.records} records, sha256 at ${sha256Path})`
    );
  } catch (error) {
    console.error(`RELEASE FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
