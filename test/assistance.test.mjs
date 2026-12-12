import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateFplPct, getFplThreshold, screenCharityCare, generateDisputePacket } from '../tools/bill-fighter.mjs';
import { loadCharityCareMap, REPO_ROOT } from '../tools/charity-care.mjs';

const policies = loadCharityCareMap(REPO_ROOT);
const seton = policies.get('dell-seton-ut');
const screen = (overrides = {}) => screenCharityCare({
  policy: seton, householdSize: 2, annualIncome: 54100, state: 'TX', year: '2026', ...overrides
});

test('incomplete information is different from a real zero, and a household size is a whole count', () => {
  for (const annualIncome of [null, '', '   ', undefined, false, -1, '4e4', '123.456', Infinity]) {
    assert.equal(screen({ annualIncome }), null, String(annualIncome));
  }
  for (const householdSize of [null, undefined, '', 0, 1.1, false, '1e2', Number.MAX_SAFE_INTEGER]) {
    assert.equal(getFplThreshold(householdSize, 'TX'), null);
    assert.equal(screen({ householdSize }), null);
  }
  for (const state of ['', 'PR', 'GU', 'ZZ']) assert.equal(screen({ state }), null);
  assert.equal(screen({ annualIncome: '0' }).fpl.fplPct, 0);
  assert.equal(screen({ state: 'DC' }).fpl.fplDollars, 21640);
  assert.equal(screen({ state: 'Alaska' }).fpl.fplDollars, 27050);
  assert.equal(screen({ state: 'Hawaii' }).fpl.fplDollars, 24890);
});

test('archived HHS tables stay distinct from policy dates and the last review of federal guidance', () => {
  for (const [year, first, increment] of [
    ['2025', [15650, 19550, 17990], [5500, 6880, 6330]],
    ['2026', [15960, 19950, 18360], [5680, 7100, 6530]]
  ]) {
    for (const [i, state] of ['DC', 'AK', 'HI'].entries()) {
      for (const householdSize of [1, 2, 4, 8, 9, 14]) {
        const result = calculateFplPct({ year, state, householdSize, annualIncome: 10000 });
        assert.equal(result.fplDollars, first[i] + (householdSize - 1) * increment[i]);
        assert.ok(result.noticeUrl.includes('FR-' + year + '-'));
      }
    }
  }
  assert.equal(screen().policyVerifiedAt, seton.verified_at);
  assert.equal(screen().guidanceCheckedAt, '2026-12-11');
  assert.equal(screen({ year: '2027' }), null);
});

test('income comparisons use whole cents at the boundary even if the displayed percent rounds down', () => {
  const boundary = screen();
  assert.equal(boundary.freeCareIncome, 54100);
  assert.equal(boundary.discountIncome, 86560);
  assert.equal(boundary.tier, 'free_care_likely');
  assert.equal(screen({ annualIncome: '54100.01' }).tier, 'discount_care_likely');
  const over = screen({ annualIncome: '86560.01' });
  assert.equal(over.fpl.fplPct, 400);
  assert.equal(over.tier, 'above_standard_fpl');
  assert.doesNotMatch(over.headline, /400% > 400%|ineligible|denied/i);
  assert.match(over.summary, /86,560\.01/);
  for (const result of [boundary, over, screen({ annualIncome: 75000 })]) {
    assert.doesNotMatch(result.headline + result.summary, /likely eligible|falls within.*under IRS|guaranteed|approved for/i);
  }
});

test('the 46 policy snapshots stay unchanged and missing thresholds stay unknown', () => {
  const original = structuredClone(policies);
  for (const policy of policies.values()) {
    const r = screen({ policy, annualIncome: 0 });
    assert.equal(r.freeCareIncome, policy.free_care_fpl_pct === null ? null : 21640 * policy.free_care_fpl_pct / 100);
    assert.equal(r.discountIncome, policy.discount_fpl_pct === null ? null : 21640 * policy.discount_fpl_pct / 100);
    if (policy.free_care_fpl_pct === null) assert.doesNotMatch(r.summary, /above free care/i);
    assert.equal(r.fapUrl, policy.fap_url);
  }
  assert.deepEqual(policies, original);
  const unverified = screen({ policy: { ...seton, fap_verified: false } });
  assert.equal(unverified.freeCareIncome, null);
  assert.equal(unverified.tier, 'policy_manual_check');
});

test('the 120-day waiting period is separate from advance notice, annual thresholds and voluntary policies', () => {
  const rights = screen().statutoryRights.join(' ');
  assert.match(rights, /first post-discharge/i);
  assert.match(rights, /120/);
  assert.match(rights, /30 days/);
  assert.match(rights, /240/);
  assert.doesNotMatch(rights, /120\+? days notice/i);
  const voluntary = screen({ policy: policies.get('encompass-health-austin') });
  assert.equal(voluntary.agbCapApplies, true);
  assert.equal(voluntary.statutoryFloorDays, null);
  assert.equal(voluntary.statutoryRights.length, 0);
  const missing = screen({ policy: policies.get('westlake-medical-center') });
  assert.doesNotMatch(missing.summary + missing.headline, /does not publish|no .* policy published/i);
});

test('a request letter asks for forms and confirmation without declaring an application filed or income proof', () => {
  const result = screen();
  const packet = generateDisputePacket({ policy: seton, charityResult: result });
  assert.doesNotMatch(packet, /54100|54,100|gross annual income|likely eligible|APPLICATION & COLLECTION HOLD/i);
  assert.match(packet, /application form/i);
  assert.match(packet, /covered providers/i);
  assert.match(packet, /IRS Section 501\(r\)/);
  assert.ok(packet.includes(seton.fap_url));
});

test('a dated letter distinguishes a billing page from policy evidence and federal guidance', () => {
  const nonprofit = generateDisputePacket({ policy: seton });
  assert.match(nonprofit, /irs\.gov\/charities-non-profits\/financial-assistance/);
  assert.ok(nonprofit.includes(seton.verified_at));
  const billingOnly = generateDisputePacket({ policy: policies.get('westlake-medical-center') });
  assert.doesNotMatch(billingOnly, /verified policy document|501\(r\)|irs\.gov/i);
  assert.match(billingOnly, /billing page/i);
});
