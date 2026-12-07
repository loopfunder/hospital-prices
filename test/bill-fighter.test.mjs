import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { describeAtlasState, parseAtlasState, serializeAtlasState } from '../tools/atlas-state.mjs';
import {
  auditBillCharge,
  BILL_FIGHTER_DISCLAIMER,
  calculateFplPct,
  checkNoSurprisesAct,
  generateDisputePacket,
  getFplThreshold,
  HHS_FPL_GUIDELINES,
  screenCharityCare
} from '../tools/bill-fighter.mjs';
import {
  buildCharityCareIndex,
  loadCharityCareMap,
  loadCharityCareRecords,
  loadHospitalManifest,
  REPO_ROOT,
  validateCharityCareRecord
} from '../tools/charity-care.mjs';
import { buildDataCatalog } from '../tools/remix/build-data-catalog.mjs';

test('HHS 2025 and 2026 FPL thresholds match official contiguous, AK, and HI tables', () => {
  assert.equal(getFplThreshold(1, 'TX', '2026'), 15960);
  assert.equal(getFplThreshold(2, 'TX', '2026'), 21640);
  assert.equal(getFplThreshold(4, 'CA', '2026'), 33000);
  assert.equal(getFplThreshold(8, 'NY', '2026'), 55720);
  assert.equal(getFplThreshold(9, 'NY', '2026'), 61400);

  assert.equal(getFplThreshold(1, 'AK', '2026'), 19950);
  assert.equal(getFplThreshold(4, 'AK', '2026'), 41250);
  assert.equal(getFplThreshold(1, 'HI', '2026'), 18360);
  assert.equal(getFplThreshold(4, 'HI', '2026'), 37950);

  assert.equal(getFplThreshold(1, 'TX', '2025'), 15650);
  assert.equal(getFplThreshold(4, 'TX', '2025'), 32150);
  assert.equal(getFplThreshold(1, 'AK', '2025'), 19550);
  assert.equal(getFplThreshold(1, 'HI', '2025'), 17990);

  assert.equal(getFplThreshold(0, 'TX', '2026'), null);
  assert.equal(getFplThreshold(-2, 'TX', '2026'), null);
  assert.ok(HHS_FPL_GUIDELINES['2026'].sourceUrl.startsWith('https://aspe.hhs.gov/'));
});

test('calculateFplPct calculates exact percentage and handles boundaries cleanly', () => {
  const zero = calculateFplPct({ householdSize: 1, annualIncome: 0, state: 'TX', year: '2026' });
  assert.equal(zero.fplPct, 0);
  assert.equal(zero.fplDollars, 15960);

  const exact200 = calculateFplPct({ householdSize: 2, annualIncome: 43280, state: 'TX', year: '2026' });
  assert.equal(exact200.fplPct, 200);
  assert.equal(exact200.region, 'contiguous');

  const ak = calculateFplPct({ householdSize: 2, annualIncome: 43280, state: 'AK', year: '2026' });
  assert.equal(ak.region, 'AK');
  assert.equal(ak.fplDollars, 27050);
  assert.equal(ak.fplPct, 160);

  assert.equal(calculateFplPct({ householdSize: 1, annualIncome: -10, state: 'TX' }), null);
  assert.equal(calculateFplPct({ householdSize: 0, annualIncome: 25000, state: 'TX' }), null);
});

test('charity-care registry covers all 46 hospitals 1:1 and matches compiled index', () => {
  const hospitals = loadHospitalManifest(REPO_ROOT);
  const records = loadCharityCareRecords(REPO_ROOT);
  assert.equal(hospitals.size, 46);
  assert.equal(records.length, 46);

  const compiled = JSON.parse(readFileSync(join(REPO_ROOT, 'data', 'charity-care.json'), 'utf8'));
  assert.equal(compiled.hospital_count, 46);
  assert.equal(compiled.hospitals.length, 46);

  const rebuilt = buildCharityCareIndex(REPO_ROOT);
  assert.equal(rebuilt.hospital_count, 46);

  const map = loadCharityCareMap(REPO_ROOT);
  const nyp = map.get('newyork-presbyterian-hospital');
  assert.equal(nyp.tax_status, 'nonprofit_501r');
  assert.equal(nyp.free_care_fpl_pct, null);
  assert.equal(nyp.discount_fpl_pct, null);
  assert.equal(nyp.fap_verified, true);

  const westlake = map.get('westlake-medical-center');
  assert.equal(westlake.tax_status, 'for_profit');
  assert.equal(westlake.fap_url, null);
  assert.equal(westlake.agb_cap_applies, false);

  const encompass = map.get('encompass-health-austin');
  assert.equal(encompass.tax_status, 'for_profit');
  assert.equal(encompass.free_care_fpl_pct, 200);
  assert.equal(encompass.discount_fpl_pct, 400);
  assert.equal(encompass.agb_cap_applies, true);
});

test('validateCharityCareRecord rejects invalid URLs, hashes, tax statuses, and inverted thresholds', () => {
  const map = loadCharityCareMap(REPO_ROOT);
  const valid = structuredClone(map.get('dell-seton-ut'));
  assert.deepEqual(validateCharityCareRecord(valid), []);

  const badUrl = { ...valid, fap_url: 'http://example.com/fap' };
  assert.ok(validateCharityCareRecord(badUrl).length > 0);

  const badHash = { ...valid, source_sha256: 'not-a-sha' };
  assert.ok(validateCharityCareRecord(badHash).length > 0);

  const badTier = { ...valid, free_care_fpl_pct: 500, discount_fpl_pct: 300 };
  assert.ok(validateCharityCareRecord(badTier).length > 0);

  const badTax = { ...valid, tax_status: 'unknown_org' };
  assert.ok(validateCharityCareRecord(badTax).length > 0);
});

test('auditBillCharge compares billed charges against CMS cash, negotiated range, and gross charge', () => {
  const proc = { code: '70551', label: 'Brain MRI without contrast', cash: 850, min: 420, max: 2400, gross: 4200 };

  const highAudit = auditBillCharge({ billedAmount: 3500, procedure: proc });
  assert.equal(highAudit.overCashDollars, 2650);
  assert.equal(highAudit.overMaxDollars, 1100);
  assert.ok(highAudit.flags.includes('EXCEEDS_MAX_NEGOTIATED'));
  assert.ok(highAudit.flags.includes('ABOVE_CASH_RATE'));

  const fairAudit = auditBillCharge({ billedAmount: 800, procedure: proc });
  assert.ok(fairAudit.flags.includes('WITHIN_CASH_BENCHMARK'));
  assert.equal(fairAudit.overCashDollars, -50);

  const hugeAudit = auditBillCharge({ billedAmount: 5000, procedure: proc });
  assert.ok(hugeAudit.flags.includes('EXCEEDS_GROSS_CHARGE'));

  assert.equal(auditBillCharge({ billedAmount: -1, procedure: proc }), null);
});

test('screenCharityCare handles free care, sliding discount, unknown numeric thresholds, and for-profit policies', () => {
  const map = loadCharityCareMap(REPO_ROOT);

  // Dell Seton: <= 250% free, 251-400% discount
  const setonFree = screenCharityCare({
    policy: map.get('dell-seton-ut'),
    householdSize: 2,
    annualIncome: 45000, // 45000 / 21640 = 207.9%
    state: 'TX',
    year: '2026'
  });
  assert.equal(setonFree.tier, 'free_care_likely');
  assert.equal(setonFree.statutoryFloorDays, 240);
  assert.equal(setonFree.agbCapApplies, true);

  const setonDisc = screenCharityCare({
    policy: map.get('dell-seton-ut'),
    householdSize: 2,
    annualIncome: 70000, // 323.5%
    state: 'TX',
    year: '2026'
  });
  assert.equal(setonDisc.tier, 'discount_care_likely');

  const setonOver = screenCharityCare({
    policy: map.get('dell-seton-ut'),
    householdSize: 2,
    annualIncome: 110000,
    state: 'TX',
    year: '2026'
  });
  assert.equal(setonOver.tier, 'above_standard_fpl');

  // NYP has null numeric FPL thresholds
  const nypRes = screenCharityCare({
    policy: map.get('newyork-presbyterian-hospital'),
    householdSize: 1,
    annualIncome: 25000,
    state: 'NY',
    year: '2026'
  });
  assert.equal(nypRes.tier, 'policy_manual_check');

  // Westlake is for-profit without published 501(r) policy
  const westlakeRes = screenCharityCare({
    policy: map.get('westlake-medical-center'),
    householdSize: 1,
    annualIncome: 18000,
    state: 'TX',
    year: '2026'
  });
  assert.equal(westlakeRes.tier, 'no_501r_policy');
  assert.equal(westlakeRes.fapUrl, null);
});

test('checkNoSurprisesAct flags federal protections accurately', () => {
  const none = checkNoSurprisesAct({});
  assert.equal(none.protected, false);
  assert.equal(none.triggers.length, 0);

  const erAndOon = checkNoSurprisesAct({
    isEmergency: true,
    isAirAmbulance: true,
    isOonAtInNetworkFacility: true,
    isUninsuredOverGfe: true,
    hasConsentWaiverSigned: true
  });
  assert.equal(erAndOon.protected, true);
  assert.equal(erAndOon.triggers.length, 4);
  assert.ok(erAndOon.triggers.some((t) => t.citation.includes('300gg-111')));
  assert.ok(erAndOon.triggers.some((t) => t.citation.includes('300gg-112')));
  assert.ok(erAndOon.triggers.some((t) => t.citation.includes('300gg-136')));
});

test('generateDisputePacket builds complete local dispute packet with citations and no fake numbers', () => {
  const hospitals = loadHospitalManifest(REPO_ROOT);
  const map = loadCharityCareMap(REPO_ROOT);
  const h = hospitals.get('dell-seton-ut');
  const pol = map.get('dell-seton-ut');
  const rec = h.procedures['70551'];
  const audit = auditBillCharge({
    billedAmount: 4000,
    procedure: {
      code: '70551',
      label: 'Brain MRI without contrast',
      cash: rec.cash_price,
      min: rec.min_negotiated,
      max: rec.max_negotiated,
      gross: rec.gross_charge
    }
  });
  const charity = screenCharityCare({ policy: pol, householdSize: 2, annualIncome: 40000, state: 'TX' });
  const nsa = checkNoSurprisesAct({ isEmergency: true });

  const packet = generateDisputePacket({
    hospital: {
      hospital_id: h.hospital_id,
      name: h.hospital_name,
      city: h.city,
      state: h.state || 'TX',
      source_url: h.source_url,
      last_updated: '2026-12-07'
    },
    policy: pol,
    audit,
    charityResult: charity,
    nsaResult: nsa,
    todayDate: '2026-12-07'
  });

  assert.ok(packet.includes('Dell Seton Medical Center at The University of Texas'));
  assert.ok(packet.includes('CPT 70551'));
  assert.ok(packet.includes(h.source_url));
  assert.ok(packet.includes(pol.fap_url));
  assert.ok(packet.includes(pol.source_sha256));
  assert.ok(packet.includes('IRS Section 501(r)'));
  assert.ok(packet.includes('42 U.S.C.'));
  assert.ok(packet.includes(BILL_FIGHTER_DISCLAIMER));
});

test('bill-fighter view parses, serializes, describes cleanly, and catalog exports charity_care', () => {
  const html = readFileSync(join(REPO_ROOT, 'index.html'), 'utf8');
  const match = html.match(/<script id="atlas-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(match, 'index.html should embed atlas-data JSON');
  const atlasData = JSON.parse(match[1]);
  assert.equal(Object.keys(atlasData.charity_care || {}).length, 46);

  const parsed = parseAtlasState('?view=bill-fighter&hospital=dell-seton-ut&cpt=99284', '', atlasData);
  assert.equal(parsed.view, 'bill-fighter');
  assert.equal(parsed.hospital, 'dell-seton-ut');
  assert.equal(parsed.cpt, '99284');

  const qs = serializeAtlasState(parsed, {}, atlasData);
  assert.equal(qs, '?view=bill-fighter&hospital=dell-seton-ut&cpt=99284');

  const desc = describeAtlasState(parsed, atlasData);
  assert.ok(desc.heading.includes('Bill Fighter'));
  assert.ok(desc.heading.includes('Dell Seton Medical Center at The University of Texas'));

  const tmpSite = mkdtempSync(join(tmpdir(), 'bf-catalog-'));
  let catalog;
  try {
    mkdirSync(join(tmpSite, 'data'), { recursive: true });
    copyFileSync(join(REPO_ROOT, 'data', 'charity-care.json'), join(tmpSite, 'data', 'charity-care.json'));
    catalog = buildDataCatalog({
      root: REPO_ROOT,
      siteDir: tmpSite,
      commit: '0'.repeat(40)
    });
  } finally {
    rmSync(tmpSite, { recursive: true, force: true });
  }
  assert.ok(catalog.exports.charity_care, 'catalog.exports.charity_care should be present');
  assert.equal(catalog.exports.charity_care.path, 'data/charity-care.json');
  assert.ok(catalog.exports.charity_care.url.endsWith('/data/charity-care.json'));

  assert.ok(html.includes('id="tab-bill-fighter"'));
  assert.ok(html.includes('id="view-bill-fighter"'));
  assert.ok(html.includes('https://loopfunder.com/help-build/hospital-prices'));
  assert.ok(html.includes('https://loopfunder.com/join.txt'));
  assert.ok(html.includes('https://loopfunder.com/mcp'));
  assert.ok(html.includes(BILL_FIGHTER_DISCLAIMER));
});
