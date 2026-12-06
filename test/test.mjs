import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import zlib from 'node:zlib';

import { extractFromFile, extractFromStream, extractFromUrl } from '../tools/extract.mjs';
import { ALLOWED_LICENCES, validateAtlasItem } from '../tools/desk-check/atlas-item.mjs';
import { PROCEDURE_CODES } from '../tools/procedures.mjs';
import { parseBswTransparencyLinks, verifySourceUrl as verifyBswUrl } from '../adapters/bsw-health.mjs';
import { parseCmsHptTxt, verifySourceUrl as verifyEncompassUrl } from '../adapters/encompass-health.mjs';
import { extractHcaLocalFile, sanitizeSourceUrl } from '../adapters/hca-local-file.mjs';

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

test('rejects non-standard CSV with leading Excel row-number column without adapter', async () => {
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

test('westlake-medical-center adapter strips row numbers & trailing WESTLAKE column and passes specialty checker', async () => {
  const westlakeSlot = {
    id: 'westlake-medical-center',
    hospital_name: 'The Hospital at Westlake Medical Center',
    registered_domain: 'www.westlakemedical.com',
    allow_partial_procedures: true,
    specialty_scope: 'surgical_and_emergency_no_obstetrics',
    min_populated_procedures: 9
  };

  const fixturePath = path.join(FIXTURES, 'westlake-nonstandard.csv');
  const rawLen = fs.statSync(fixturePath).size;
  const res = await extractFromFile(fixturePath, {
    hospitalId: westlakeSlot.id,
    hospitalName: westlakeSlot.hospital_name,
    sourceUrl: 'https://www.westlakemedical.com/wp-content/uploads/2024/10/820578078_westlake-surgical_standardcharges.csv',
    adapter: 'westlake-medical-center'
  });

  assert.equal(res.stats.adapter, 'westlake-medical-center');
  assert.equal(res.record.source_bytes, rawLen, 'must hash untouched raw CSV bytes');
  assert.equal(res.record.template_version, '2.0.0');
  assert.equal(res.record.procedures['59409'].gross_charge, null, 'omitted OB code must remain null');
  assert.equal(res.record.procedures['70551'].gross_charge, 2197);
  assert.equal(res.record.procedures['70551'].payer_rate_count, 2);

  const check = validateAtlasItem(res.canonical, westlakeSlot);
  assert.equal(check.ok, true, check.errors.join('; '));

  // Acute-care slot without allow_partial_procedures must still reject omitted 59409
  const acuteSlot = {
    id: westlakeSlot.id,
    hospital_name: westlakeSlot.hospital_name,
    registered_domain: westlakeSlot.registered_domain
  };
  assert.equal(validateAtlasItem(res.canonical, acuteSlot).ok, false);
});

test('encompass-health adapter verifies cms-hpt.txt CDN provenance and extracts CDM-typed rehab CPTs', async () => {
  const encompassSlot = {
    id: 'encompass-health-austin',
    hospital_name: 'Encompass Health Rehabilitation Hospital of Austin',
    registered_domain: 'www.encompasshealth.com',
    mrf_host: 'edge.sitecorecloud.io',
    mrf_host_verified_via: 'cms-hpt.txt',
    cms_hpt_url: 'https://www.encompasshealth.com/cms-hpt.txt',
    mrf_url: 'https://edge.sitecorecloud.io/encompass/261408389_Encompass-Austin_standardcharges.csv',
    allow_partial_procedures: true,
    specialty_scope: 'inpatient_rehabilitation',
    min_populated_procedures: 7
  };

  const sampleHpt = [
    'location-name: Encompass Health Rehabilitation Hospital of Austin',
    'source-page-url: https://www.encompasshealth.com/locations/austin-rehab/financial-information/price-transparency',
    `mrf-url: ${encompassSlot.mrf_url}`,
    'contact-name: Ryan Wilson'
  ].join('\n');

  const blocks = parseCmsHptTxt(sampleHpt);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]['mrf-url'], encompassSlot.mrf_url);

  const mockFetchOk = async () => ({ ok: true, status: 200, text: async () => sampleHpt });
  const verified = await verifyEncompassUrl(encompassSlot, { fetchImpl: mockFetchOk });
  assert.equal(verified.mrfUrl, encompassSlot.mrf_url);

  // Reject if cms-hpt.txt does not list the claimed CDN URL
  const mockFetchMismatch = async () => ({
    ok: true,
    status: 200,
    text: async () => 'location-name: Other\nmrf-url: https://edge.sitecorecloud.io/other.csv\n'
  });
  await assert.rejects(() => verifyEncompassUrl(encompassSlot, { fetchImpl: mockFetchMismatch }), /CDN provenance check failed/);

  const res = await extractFromFile(path.join(FIXTURES, 'encompass-rehab-cdm.csv'), {
    hospitalId: encompassSlot.id,
    hospitalName: encompassSlot.hospital_name,
    sourceUrl: encompassSlot.mrf_url,
    adapter: 'encompass-health'
  });

  assert.equal(res.stats.adapter, 'encompass-health');
  assert.equal(res.record.procedures['70551'].gross_charge, 1959);
  assert.equal(res.record.procedures['70551'].payer_rate_count, 2);
  assert.equal(res.record.procedures['59409'].gross_charge, null);
  assert.equal(res.record.procedures['93005'].gross_charge, null);
  assert.equal(res.record.procedures['99284'].gross_charge, null);

  const check = validateAtlasItem(res.canonical, encompassSlot);
  assert.equal(check.ok, true, check.errors.join('; '));

  // Unverified third-party CDN host must still be rejected by checker
  const evilCanonical = res.canonical.replace('edge.sitecorecloud.io', 'evil.cdn.example');
  assert.equal(validateAtlasItem(evilCanonical, encompassSlot).ok, false);
});

test('bsw-health adapter discovers and verifies Azure CDN MRF links from official SSR page', async () => {
  const mrfUrl =
    'https://wadcdn.azureedge.net/bswhealth/com/siteassets/pricing-transparency/813040663_baylor-scott--white-medical-center--austin_standardcharges.csv';
  const bswSlot = {
    id: 'bsw-medical-center-austin',
    hospital_name: 'Baylor Scott & White Medical Center - Austin',
    registered_domain: 'www.bswhealth.com',
    mrf_host: 'wadcdn.azureedge.net',
    mrf_host_verified_via: 'official_transparency_page',
    source_page_url: 'https://www.bswhealth.com/patient-tools/registration-and-billing/estimate-your-cost-of-care',
    mrf_url: mrfUrl
  };

  const sampleHtml = `<html><body><a href="${mrfUrl}">Download CSV</a></body></html>`;
  assert.deepEqual(parseBswTransparencyLinks(sampleHtml), [mrfUrl]);

  const verified = await verifyBswUrl(bswSlot, {
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => sampleHtml })
  });
  assert.equal(verified.mrfUrl, mrfUrl);

  await assert.rejects(
    () =>
      verifyBswUrl(bswSlot, {
        fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<html><body>No links</body></html>' })
      }),
    /BSW transparency page provenance check failed/
  );
});

test('hca-local-file adapter refuses remote fetches, strips SAS tokens, and extracts user-downloaded HCA JSON cleanly', async () => {
  const hcaSlot = {
    id: 'st-davids-medical-center',
    hospital_name: "St. David's Medical Center",
    registered_domain: 'www.stdavids.com',
    source_page_url: 'https://www.stdavids.com/patients-and-visitors/patient-financial-resources/pricing-estimates-and-information'
  };

  // Must refuse automated network fetching
  await assert.rejects(
    () =>
      extractFromUrl('https://www.stdavids.com/cms-hpt.txt', {
        hospitalId: hcaSlot.id,
        hospitalName: hcaSlot.hospital_name,
        adapter: 'hca-local-file'
      }),
    /local-file-only/
  );

  // Must strip ephemeral SAS query tokens
  assert.equal(
    sanitizeSourceUrl('https://www.stdavids.com/mrf/stdavids_standardcharges.json?sv=2024-01-01&sig=SECRET'),
    'https://www.stdavids.com/mrf/stdavids_standardcharges.json'
  );

  const res = await extractHcaLocalFile({
    localFile: path.join(FIXTURES, 'hca-local-v3.json'),
    slot: hcaSlot,
    sourceUrl: 'https://www.stdavids.com/mrf/stdavids_standardcharges.json?sv=2024-01-01&sig=SECRET'
  });

  assert.equal(res.record.source_url, 'https://www.stdavids.com/mrf/stdavids_standardcharges.json');
  // Facility row ($4800) must win over professional row ($450)
  assert.equal(res.record.procedures['70551'].gross_charge, 4800);
  assert.equal(res.record.procedures['70551'].payer_rate_count, 2);

  const check = validateAtlasItem(res.canonical, hcaSlot);
  assert.equal(check.ok, true, check.errors.join('; '));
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

// Hospital price cards describe facility services. A professional fee for the
// same CPT must never alter that facility range or its distinct payer count.
for (const layout of ['json', 'csv-tall', 'csv-wide']) {
  test(`default ${layout} extraction keeps professional charges out of facility prices`, async () => {
    let source;
    if (layout === 'json') {
      source = JSON.stringify({ hospital_name: 'Mixed billing hospital', version: '3.0.0', standard_charge_information: [{
        description: 'ER LEVEL 4', code_information: [{ code: '99284', type: 'CPT' }],
        standard_charges: [
          { billing_class: 'facility', setting: 'outpatient', gross_charge: 2000, discounted_cash: 1000, minimum: 500, maximum: 1500, payers_information: [{ payer_name: 'Facility insurer', plan_name: 'PPO', standard_charge_dollar: 800 }] },
          { billing_class: 'professional', setting: 'outpatient', gross_charge: 200, discounted_cash: 100, minimum: 5.69, maximum: 150, payers_information: [{ payer_name: 'Physician insurer', plan_name: 'PPO', standard_charge_dollar: 50 }] }
        ]
      }] });
    } else {
      const common = 'description,code|1,code|1|type,billing_class,setting,standard_charge|gross,standard_charge|discounted_cash,standard_charge|min,standard_charge|max';
      const tall = layout === 'csv-tall';
      const headers = common + (tall ? ',payer_name,plan_name,standard_charge|negotiated_dollar' : ',standard_charge|Facility insurer|PPO|negotiated_dollar,standard_charge|Physician insurer|PPO|negotiated_dollar');
      source = ['hospital_name,version', 'Mixed billing hospital,3.0.0', headers,
        'ER LEVEL 4,99284,CPT,facility,outpatient,2000,1000,500,1500' + (tall ? ',Facility insurer,PPO,800' : ',800,'),
        'ER LEVEL 4,99284,CPT,professional,outpatient,200,100,5.69,150' + (tall ? ',Physician insurer,PPO,50' : ',,50')
      ].join('\n');
    }
    const { record } = await extractFromStream(Readable.from([Buffer.from(source)]), {
      hospitalId: 'mixed-billing', sourceUrl: 'https://hospital.example.org/mrf'
    });
    assert.deepEqual(record.procedures['99284'], {
      cash_price: 1000, gross_charge: 2000, min_negotiated: 500,
      max_negotiated: 1500, payer_rate_count: 1
    });
  });
}

test('official CHRISTUS 99284 outlier remains a dollar fee and percentage-only payers stay excluded', async () => {
  const { record } = await extractFromFile(path.join(FIXTURES, 'christus-99284-source-row.json'), {
    hospitalId: 'christus-santa-rosa-san-marcos',
    sourceUrl: 'https://www.christushealth.org/-/media/christus-health/plan-care/files/bill-pay/machine-readable-files/741109665_santarosahospitalsanmarcos_standardcharges.json'
  });
  assert.deepEqual(record.procedures['99284'], {
    cash_price: null, gross_charge: null, min_negotiated: 5.69,
    max_negotiated: 3549, payer_rate_count: 29
  });
});

test('city and address metadata propagate through extractor and validateAtlasItem enforces slot match and formatting', async () => {
  const slotWithLocation = {
    id: 'fixture-hospital',
    hospital_name: 'Fixture General Hospital',
    city: 'Waco',
    address: '6901 Medical Pkwy, Waco, TX 76712',
    registered_domain: 'hospital.example.org'
  };

  const res = await extractFromFile(path.join(FIXTURES, 'cms-v3-json.json'), {
    hospitalId: slotWithLocation.id,
    hospitalName: slotWithLocation.hospital_name,
    city: slotWithLocation.city,
    address: slotWithLocation.address,
    sourceUrl: 'https://hospital.example.org/mrf/standardcharges.json'
  });

  assert.equal(res.record.city, 'Waco');
  assert.equal(res.record.address, '6901 Medical Pkwy, Waco, TX 76712');
  assert.equal(validateAtlasItem(res.canonical, slotWithLocation).ok, true);

  // Missing city/address when slot declares them must fail
  const withoutLocation = await extractFromFile(path.join(FIXTURES, 'cms-v3-json.json'), {
    hospitalId: slotWithLocation.id,
    hospitalName: slotWithLocation.hospital_name,
    sourceUrl: 'https://hospital.example.org/mrf/standardcharges.json'
  });
  assert.equal(validateAtlasItem(withoutLocation.canonical, slotWithLocation).ok, false);

  // Mismatched city or address must fail
  const wrongCity = JSON.parse(res.canonical);
  wrongCity.city = 'Austin';
  assert.equal(validateAtlasItem(JSON.stringify(wrongCity, null, 2) + '\n', slotWithLocation).ok, false);

  // Multiline or empty city/address must fail even without slot location
  const multilineAddr = JSON.parse(res.canonical);
  multilineAddr.address = 'Line 1\nLine 2';
  assert.equal(validateAtlasItem(JSON.stringify(multilineAddr, null, 2) + '\n', FAKE_SLOT).ok, false);

  const emptyCity = JSON.parse(res.canonical);
  emptyCity.city = '   ';
  assert.equal(validateAtlasItem(JSON.stringify(emptyCity, null, 2) + '\n', FAKE_SLOT).ok, false);

  // hca-local-file adapter forwards slot.city and slot.address
  const hcaSlot = {
    id: 'st-davids-medical-center',
    hospital_name: "St. David's Medical Center",
    city: 'Austin',
    address: '919 E 32nd St, Austin, TX 78705',
    registered_domain: 'www.stdavids.com'
  };
  const hcaRes = await extractHcaLocalFile({
    localFile: path.join(FIXTURES, 'hca-local-v3.json'),
    slot: hcaSlot,
    sourceUrl: 'https://www.stdavids.com/mrf/stdavids_standardcharges.json?sig=1'
  });
  assert.equal(hcaRes.record.city, 'Austin');
  assert.equal(hcaRes.record.address, '919 E 32nd St, Austin, TX 78705');
  assert.equal(validateAtlasItem(hcaRes.canonical, hcaSlot).ok, true);
});
