import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { buildRelease, creditsText, readZipEntries } from '../tools/remix/build-release.mjs';
import { sha256, VENDOR_OR_MODEL_RE } from '../tools/remix/lib.mjs';

const TEST_COMMIT = '0123456789abcdef0123456789abcdef01234567';

test('buildRelease packs deterministic release archive with catalog, CREDITS.txt, city/address metadata, and valid CRCs', (t) => {
  const root = process.cwd();
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'hospital-release-test-'));
  t.after(() => fs.rmSync(tmpOut, { recursive: true, force: true }));

  const { zipPath, sha256Path, catalog } = buildRelease({
    root,
    outDir: tmpOut,
    commit: TEST_COMMIT,
    creditsPath: path.join(root, 'desk/credits.json')
  });

  const expectedPrefix = 'hospital-prices-0123456789ab/';
  assert.equal(path.basename(zipPath), 'hospital-prices-0123456789ab.zip');
  assert.ok(fs.existsSync(zipPath), 'release zip must exist');
  assert.ok(fs.existsSync(sha256Path), 'release .sha256 must exist');

  const zipBuf = fs.readFileSync(zipPath);
  const shaLine = fs.readFileSync(sha256Path, 'utf8').trim();
  assert.equal(shaLine, `${sha256(zipBuf)}  hospital-prices-0123456789ab.zip`);

  const entries = readZipEntries(zipBuf);
  const entryNames = entries.map((e) => e.name);
  for (const name of entryNames) {
    assert.ok(name.startsWith(expectedPrefix), `entry "${name}" must live inside ${expectedPrefix}`);
  }

  for (const req of [
    'catalog.json',
    'CREDITS.txt',
    'use.txt',
    'LICENSE',
    'data.ndjson',
    'data.csv',
    'datapackage.json',
    'data/index.json',
    'data/hospitals/index.json',
    'data/all.ndjson'
  ]) {
    assert.ok(entryNames.includes(`${expectedPrefix}${req}`), `missing ${req} in release zip`);
  }

  const catalogEntry = entries.find((e) => e.name === `${expectedPrefix}catalog.json`);
  const packedCatalog = JSON.parse(catalogEntry.data.toString('utf8'));
  assert.equal(packedCatalog.schema, 'loopfunder-data-catalog-v1');
  assert.equal(packedCatalog.release_root, expectedPrefix);
  assert.equal(packedCatalog.links.release, 'https://github.com/loopfunder/hospital-prices/releases/latest');
  assert.ok(packedCatalog.counts.records >= 26, `expected 26+ records, got ${packedCatalog.counts.records}`);

  for (const rec of packedCatalog.records) {
    assert.ok(typeof rec.city === 'string' && rec.city.length > 0, `${rec.id} missing city in catalog.json`);
    assert.ok(typeof rec.address === 'string' && rec.address.length > 0, `${rec.id} missing address in catalog.json`);
    assert.ok(entryNames.includes(`${expectedPrefix}${rec.files.json.path}`), `missing ${rec.files.json.path} in zip`);
  }

  const ndjsonEntry = entries.find((e) => e.name === `${expectedPrefix}data.ndjson`);
  const firstNdjson = JSON.parse(ndjsonEntry.data.toString('utf8').split('\n')[0]);
  assert.ok(firstNdjson.city && firstNdjson.address, 'data.ndjson records must include city and address');

  const csvEntry = entries.find((e) => e.name === `${expectedPrefix}data.csv`);
  const csvHeader = csvEntry.data.toString('utf8').split('\n')[0].split(',');
  assert.ok(csvHeader.includes('city'), 'data.csv must include city column');
  assert.ok(csvHeader.includes('address'), 'data.csv must include address column');

  const creditsEntry = entries.find((e) => e.name === `${expectedPrefix}CREDITS.txt`).data.toString('utf8');
  assert.equal(creditsEntry, creditsText(catalog));
  assert.match(creditsEntry, /~atlas-extractor/);
  assert.doesNotMatch(creditsEntry, VENDOR_OR_MODEL_RE);
  assert.doesNotMatch(creditsEntry, /\btokens?\b/i);

  const useText = entries.find((e) => e.name === `${expectedPrefix}use.txt`).data.toString('utf8');
  assert.doesNotMatch(useText, VENDOR_OR_MODEL_RE);
  assert.doesNotMatch(useText, /\btokens?\b/i);
  assert.doesNotMatch(JSON.stringify(packedCatalog), VENDOR_OR_MODEL_RE);
  assert.doesNotMatch(JSON.stringify(packedCatalog), /\btokens?\b/i);
});

test('buildRelease fails closed when use.txt is missing', (t) => {
  const root = process.cwd();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hospital-missing-use-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));

  const repoCopy = path.join(work, 'repo');
  fs.cpSync(root, repoCopy, {
    recursive: true,
    filter: (src) => {
      const rel = src.slice(root.length);
      return rel !== '/.git' && rel !== '/_site' && rel !== '/dist';
    }
  });
  fs.rmSync(path.join(repoCopy, 'use.txt'));

  assert.throws(
    () =>
      buildRelease({
        root: repoCopy,
        outDir: path.join(work, 'out'),
        commit: TEST_COMMIT,
        creditsPath: path.join(repoCopy, 'desk/credits.json')
      }),
    /use\.txt/
  );
});

test('release workflow enforces permissions, finite timeouts, credential hygiene, and safe env usage', () => {
  const yml = fs.readFileSync(path.resolve('.github/workflows/release.yml'), 'utf8');
  assert.match(yml, /persist-credentials:\s*false/);
  assert.match(yml, /timeout-minutes:\s*[1-9][0-9]*/);
  assert.match(yml, /contents:\s*read/);
  assert.match(yml, /contents:\s*write/);
  assert.match(yml, /!github\.event\.repository\.private/);
  assert.match(yml, /\^\(latest\|v\[0-9A-Za-z\._-\]\+\)\$/);
  assert.match(yml, /--notes-file\s+dist\/release-notes\.md/);
  assert.match(yml, /CREDITS\.txt/);
  assert.doesNotMatch(yml, /secrets\./);
  assert.match(yml, /build-release\.mjs/);

  // Ensure zero ${{ ... }} interpolation inside run: shell blocks
  const lines = yml.split('\n');
  let inRun = false;
  let runIndent = 0;
  for (const line of lines) {
    const runMatch = /^(\s*)run:\s*\|?/.exec(line);
    if (runMatch) {
      inRun = true;
      runIndent = runMatch[1].length;
      if (line.includes('${{')) {
        assert.fail(`disallowed expression interpolation on run line: ${line}`);
      }
      continue;
    }
    if (inRun) {
      if (line.trim() === '') continue;
      const indent = /^(\s*)/.exec(line)[1].length;
      if (indent <= runIndent) {
        inRun = false;
      } else if (line.includes('${{')) {
        assert.fail(`disallowed expression interpolation inside run block: ${line}`);
      }
    }
  }
});
