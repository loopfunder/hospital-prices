import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import zlib from 'node:zlib';

import { extractFromFile, extractFromStream } from '../tools/extract.mjs';
import { ALLOWED_LICENCES, validateAtlasItem } from '../tools/desk-check/atlas-item.mjs';
import { PROCEDURE_CODES } from '../tools/procedures.mjs';

const FIXTURES = path.resolve('test/fixtures');

const FAKE_SLOT = {
  id: 'fixture-hospital',
  hospital_name: 'Fixture General Hospital',
  registered_domain: 'hospital.example.org'
};

function makeSingleEntryZip(filename, contentBuffer) {
  const nameBuf = Buffer.from(filename, 'utf8');
  const deflated = zlib.deflateRawSync(contentBuffer);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0); // local file header sig
  header.writeUInt16LE(20, 4); // version needed
  header.writeUInt16LE(0, 6); // flags
  header.writeUInt16LE(8, 8); // deflate
  header.writeUInt16LE(0, 10);
  header.writeUInt16LE(0, 12);
  header.writeUInt32LE(0, 14); // crc32 (unused by streaming raw inflate)
  header.writeUInt32LE(deflated.length, 18);
  header.writeUInt32LE(contentBuffer.length, 22);
  header.writeUInt16LE(nameBuf.length, 26);
  header.writeUInt16LE(0, 28);
  return Buffer.concat([header, nameBuf, deflated]);
}

test('extracts CMS v3.0.0 JSON fixture deterministically and passes sandbox checker', async () => {
  const fixturePath = path.join(FIXTURES, 'cms-v3-json.json');
  const res1 = await extractFromFile(fixturePath, {
    hospitalId: FAKE_SLOT.id,
    hospitalName: FAKE_SLOT.hospital_name,
    sourceUrl: 'https://hospital.example.org/mrf/standardcharges.json'
  });
  const res2 = await extractFromFile(fixturePath, {
    hospitalId: FAKE_SLOT.id,
    hospitalName: FAKE_SLOT.hospital_name,
    sourceUrl: 'https://hospital.example.org/mrf/standardcharges.json'
  });

  assert.equal(res1.canonical, res2.canonical, 'repeated runs must be byte-identical');
  assert.equal(res1.stats.output_sha256, res2.stats.output_sha256);
  assert.equal(res1.record.template_version, '3.0.0');
  assert.equal(res1.record.procedures['70551'].gross_charge, 3500.1);
  assert.equal(res1.record.procedures['70551'].payer_rate_count, 2);
  assert.match(res1.canonical, /"gross_charge": 3500\.10/, 'currency must serialize with fixed 2 decimals');

  const check = validateAtlasItem(res1.canonical, FAKE_SLOT);
  assert.equal(check.ok, true, `expected valid submission, got: ${check.errors.join('; ')}`);
});

test('extracts CMS v3.0.0 Tall CSV fixture (with multi-line quoted attestation) and prefers unmodified rows', async () => {
  const fixturePath = path.join(FIXTURES, 'cms-v3-tall.csv');
  const res = await extractFromFile(fixturePath, {
    hospitalId: FAKE_SLOT.id,
    hospitalName: 'Fixture Tall CSV Hospital',
    sourceUrl: 'https://hospital.example.org/mrf/standardcharges.csv'
  });

  assert.equal(res.stats.detected_format, 'csv-tall');
  assert.equal(res.record.template_version, '3.0.0');
  // CPT 70551 has both unmodified ($3600) and modifier 52 ($1800) rows; unmodified tier must win
  assert.equal(res.record.procedures['70551'].gross_charge, 3600);
  assert.equal(res.record.procedures['70551'].payer_rate_count, 2);
  assert.equal(res.record.procedures['70551'].min_negotiated, 400);
  assert.equal(res.record.procedures['70551'].max_negotiated, 2400);

  const check = validateAtlasItem(res.canonical, FAKE_SLOT);
  assert.equal(check.ok, true, check.errors.join('; '));
});

test('extracts CMS v3.0.0 Wide CSV fixture', async () => {
  const fixturePath = path.join(FIXTURES, 'cms-v3-wide.csv');
  const res = await extractFromFile(fixturePath, {
    hospitalId: FAKE_SLOT.id,
    hospitalName: 'Fixture Wide CSV Hospital',
    sourceUrl: 'https://hospital.example.org/mrf/wide.csv'
  });

  assert.equal(res.stats.detected_format, 'csv-wide');
  assert.equal(res.record.procedures['70551'].gross_charge, 3200);
  assert.equal(res.record.procedures['70551'].payer_rate_count, 2);
  assert.equal(res.record.procedures['70551'].min_negotiated, 900);
  assert.equal(res.record.procedures['70551'].max_negotiated, 1050.25);

  const check = validateAtlasItem(res.canonical, FAKE_SLOT);
  assert.equal(check.ok, true, check.errors.join('; '));
});

test('extracts ZIP-wrapped CSV with UTF-8 BOM and hashes raw ZIP bytes', async () => {
  const csvBytes = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    fs.readFileSync(path.join(FIXTURES, 'cms-v3-tall.csv'))
  ]);
  const zipBytes = makeSingleEntryZip('fixture_standardcharges.csv', csvBytes);
  const res = await extractFromStream(Readable.from([zipBytes.subarray(0, 17), zipBytes.subarray(17)]), {
    hospitalId: FAKE_SLOT.id,
    hospitalName: 'Fixture ZIP Hospital',
    sourceUrl: 'https://hospital.example.org/mrf/standardcharges.zip'
  });

  assert.equal(res.stats.is_zip, true);
  assert.equal(res.record.source_bytes, zipBytes.length);
  assert.equal(res.record.procedures['70551'].gross_charge, 3600);
  assert.equal(validateAtlasItem(res.canonical, FAKE_SLOT).ok, true);
});

test('rejects non-standard CSV with leading Excel row-number column (needs adapter)', async () => {
  await assert.rejects(
    () =>
      extractFromFile(path.join(FIXTURES, 'nonstandard-row-numbers.csv'), {
        hospitalId: 'nonstandard',
        hospitalName: 'Nonstandard',
        sourceUrl: 'https://hospital.example.org/bad.csv'
      }),
    /Non-standard CMS CSV/
  );
});

test('sandbox checker enforces CC0-1.0, attested_original, domain match, code list, sanity, and canonical bytes', async () => {
  assert.deepEqual([...ALLOWED_LICENCES], ['CC0-1.0']);

  const base = await extractFromFile(path.join(FIXTURES, 'cms-v3-json.json'), {
    hospitalId: FAKE_SLOT.id,
    hospitalName: FAKE_SLOT.hospital_name,
    sourceUrl: 'https://hospital.example.org/mrf/standardcharges.json'
  });

  // 1. Disallowed licence
  const badLic = base.canonical.replace('"CC0-1.0"', '"CC-BY-4.0"');
  assert.equal(validateAtlasItem(badLic, FAKE_SLOT).ok, false);

  // 2. Missing attested_original
  const badAtt = base.canonical.replace('"attested_original": true', '"attested_original": false');
  assert.equal(validateAtlasItem(badAtt, FAKE_SLOT).ok, false);

  // 3. Wrong host domain
  const badDomain = base.canonical.replace('hospital.example.org', 'evil.example.net');
  assert.equal(validateAtlasItem(badDomain, FAKE_SLOT).ok, false);

  // 4. Timestamp smuggled into JSON
  const withTimestamp = base.canonical.replace(
    '"template_version": "3.0.0"',
    '"extracted_at": "2026-12-05T00:00:00Z",\n  "template_version": "3.0.0"'
  );
  assert.equal(validateAtlasItem(withTimestamp, FAKE_SLOT).ok, false);

  // 5. min_negotiated > max_negotiated
  const obj = JSON.parse(base.canonical);
  obj.procedures['70551'].min_negotiated = 9999.0;
  obj.procedures['70551'].max_negotiated = 100.0;
  assert.equal(validateAtlasItem(JSON.stringify(obj, null, 2) + '\n', FAKE_SLOT).ok, false);

  // 6. Missing procedure code
  const missingCode = JSON.parse(base.canonical);
  delete missingCode.procedures[PROCEDURE_CODES[0]];
  assert.equal(validateAtlasItem(JSON.stringify(missingCode, null, 2) + '\n', FAKE_SLOT).ok, false);

  // 7. Non-canonical key order / formatting
  assert.equal(validateAtlasItem(JSON.stringify(JSON.parse(base.canonical)) + '\n', FAKE_SLOT).ok, false);
});
