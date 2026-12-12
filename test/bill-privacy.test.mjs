import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { describeAtlasState } from '../tools/atlas-state.mjs';
import { auditBillCharge, generateDisputePacket } from '../tools/bill-fighter.mjs';
import { loadCharityCareMap, loadHospitalManifest, REPO_ROOT } from '../tools/charity-care.mjs';

const hospitals = loadHospitalManifest(REPO_ROOT);
const policies = loadCharityCareMap(REPO_ROOT);
const hospital = hospitals.get('dell-seton-ut');
const procedure = { code: '70551', cash: 1052.19, gross: 2922.75, min: 162.73, max: 1969 };
const audit = auditBillCharge({ billedAmount: '1052.20', procedure });
const patient = { patientName: 'Example Patient', accountNumber: 'DEMO-4921', serviceDate: '2026-01-14' };

test('no audit is produced from blanks, malformed amounts, absent prices or an unconfirmed line match', () => {
  for (const billedAmount of ['', ' ', null, true, '-2', '1,2', '1e3', '12.001']) {
    assert.equal(auditBillCharge({ billedAmount, procedure }), null);
  }
  assert.equal(auditBillCharge({ billedAmount: 1000, procedure, confirmedMatch: false }), null);
  assert.equal(auditBillCharge({ billedAmount: 1000, procedure: { code: '59409' } }), null);
  assert.equal(auditBillCharge({ billedAmount: 0, procedure }).billedAmount, 0);
  assert.equal(audit.overCashDollars, 0.01);
});

test('all 460 public procedure rows preserve actual prices, missing values and an absence of comparators', () => {
  let count = 0;
  for (const h of hospitals.values()) {
    for (const [code, row] of Object.entries(h.procedures)) {
      count++;
      const expected = { cash: row.cash_price, min: row.min_negotiated, max: row.max_negotiated, gross: row.gross_charge };
      const line = auditBillCharge({ billedAmount: 108.05, procedure: { code, ...expected } });
      if (Object.values(expected).every((value) => value === null)) assert.equal(line, null);
      else {
        assert.deepEqual(line.benchmarks, expected);
        if (row.cash_price === null) assert.equal(line.overCashDollars, null);
        if (row.max_negotiated === null) assert.equal(line.overMaxDollars, null);
      }
    }
  }
  assert.equal(count, 460);
});

test('a confirmed charge prompts a comparison question, never an assumed price cap or the wrong source date', () => {
  const letter = generateDisputePacket({ hospital: { ...hospital, record_date: '2026-12-06' }, audit });
  assert.ok(letter.includes(hospital.hospital_name));
  assert.match(letter, /CPT 70551/);
  assert.match(letter, /\$1,052\.20/);
  assert.match(letter, /atlas record.*2026-12-06/i);
  assert.doesNotMatch(letter, /at most your|highest published commercial|file \(dated|CMS cash price benchmark/i);
  const free = auditBillCharge({ procedure: { ...procedure, cash: 0 }, billedAmount: 5 });
  assert.equal(free.overCashPct, null);
  assert.doesNotMatch(generateDisputePacket({ audit: free }), /null%|NaN|Infinity/);
});

test('identifiers require explicit inclusion and cannot create extra lines in the outgoing letter', () => {
  const redacted = generateDisputePacket({ hospital, ...patient });
  for (const value of Object.values(patient)) assert.ok(!redacted.includes(value));
  const included = generateDisputePacket({ hospital, ...patient, includeIdentifiers: true });
  for (const value of Object.values(patient)) assert.ok(included.includes(value));
  const altered = generateDisputePacket({ hospital, includeIdentifiers: true, patientName: 'A\r\nWrong line', serviceDate: '2026-02-31' });
  assert.doesNotMatch(altered, /\nWrong line|2026-02-31/);
});

test('a stale facility policy is not attributed to the new addressee', () => {
  const policy = policies.get('encompass-health-austin');
  const letter = generateDisputePacket({ hospital, policy });
  assert.ok(letter.includes(hospital.hospital_name));
  assert.ok(!letter.includes(policy.fap_url));
  assert.ok(!letter.includes(policy.source_sha256));
});

test('the built worksheet has blank, non-autofilled fields without persistent storage or automatic requests', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const card = html.split('id="view-bill-fighter"')[1].split('</section>')[0];
  const inputs = card.match(/<input\b[^>]*>/g);
  assert.ok(inputs.length >= 10);
  for (const field of inputs) {
    assert.match(field, /autocomplete="off"/);
    assert.doesNotMatch(field, /\bvalue="[^"]+"|\bchecked\b/);
  }
  assert.doesNotMatch(html, /\b(?:localStorage|sessionStorage|indexedDB|XMLHttpRequest|sendBeacon|WebSocket)\b|\bfetch\s*\(/);
  assert.ok(card.includes('id="bf-clear"') && card.includes('id="bf-confirm-code"'));
});

test('the worksheet heading cannot imply every facility is subject to 501(r)', () => {
  const sample = {
    procedures: [{ code: '70551', label: 'Brain MRI' }],
    hospitals: [hospitals.get('westlake-medical-center')]
  };
  const { heading } = describeAtlasState({ view: 'bill-fighter', hospital: 'westlake-medical-center', cpt: '70551' }, sample);
  assert.match(heading, /Bill Fighter/);
  assert.doesNotMatch(heading, /501\(r\)/);
});
