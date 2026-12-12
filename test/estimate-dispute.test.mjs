import assert from 'node:assert/strict';
import test from 'node:test';
import * as billing from '../tools/bill-fighter.mjs';

const estimate = {
  estimate: '280.01', bill: '680.01', sameProvider: true, writtenEstimate: true,
  toldProvider: true, recentCare: true, initialBillDate: '2026-08-13', today: '2026-12-11'
};
function compare(changes = {}) {
  return billing.compareGoodFaithEstimate({ ...estimate, ...changes });
}
function review(changes = {}) {
  return billing.checkNoSurprisesAct({ coverage: 'self-pay', estimate: { ...estimate, ...changes } });
}

test('the $400 comparison is per provider and uses cents, including a true zero estimate', () => {
  const exact = compare();
  assert.equal(exact.difference, 400);
  assert.equal(exact.status, 'review-with-cms');
  assert.equal(compare({ bill: '680' }).difference, 399.99);
  assert.equal(compare({ bill: '680' }).status, 'below-amount');
  assert.equal(compare({ bill: 20 }).difference, -260.01);
  assert.equal(compare({ estimate: 0, bill: 400 }).status, 'review-with-cms');
  const separate = compare({ sameProvider: false });
  assert.equal(separate.status, 'check-provider');
  assert.equal(separate.difference, null);
});

test('an absent or malformed amount and unconfirmed history are never affirmative prompts', () => {
  for (const invalid of ['', ' ', null, undefined, '0.000', '-40', '3e4', NaN, false]) {
    assert.equal(compare({ estimate: invalid }).status, 'check-amounts');
    assert.equal(compare({ bill: invalid }).status, 'check-amounts');
    assert.equal(review({ estimate: invalid }).triggers.length, 0);
  }
  for (const field of ['writtenEstimate', 'toldProvider', 'recentCare']) {
    assert.equal(compare({ [field]: false }).status, 'check-history');
    assert.equal(review({ [field]: false }).triggers.length, 0);
  }
});

test('the printed bill date yields a conservative calendar marker across leap day and clock changes', () => {
  assert.equal(compare().calendarDays, 120);
  assert.equal(compare().planningDate, '2026-12-11');
  assert.equal(compare({ today: '2026-12-12' }).status, 'check-timing');
  assert.equal(compare({ today: '2026-12-10' }).calendarDays, 119);
  const leap = compare({ initialBillDate: '2024-02-29', today: '2024-06-28' });
  assert.equal(leap.calendarDays, 120);
  assert.equal(leap.planningDate, '2024-06-28');
  for (const initialBillDate of ['', '2026-02-29', '2026-12-12', '2026-07-32', '2021-12-29', 'not a date']) {
    assert.equal(compare({ initialBillDate }).status, 'check-date');
    assert.equal(review({ initialBillDate }).triggers.length, 0);
  }
  const overdue = compare({ initialBillDate: '2026-01-01' });
  assert.match(overdue.nextStep, /CMS/);
  assert.doesNotMatch(overdue.nextStep, /ineligible|deadline has passed|cannot dispute/i);
});

test('coverage choice separates insured protections from self-pay dispute prompts', () => {
  const events = { isEmergency: true, isUninsuredOverGfe: true, estimate };
  for (const coverage of ['', 'other']) {
    const unknown = billing.checkNoSurprisesAct({ ...events, coverage });
    assert.equal(unknown.triggers.length, 0);
  }
  const insured = billing.checkNoSurprisesAct({ ...events, coverage: 'private', hasConsentWaiverSigned: true });
  assert.deepEqual(insured.triggers.map((item) => item.code), ['NSA_EMERGENCY']);
  assert.match(insured.triggers[0].summary, /post-stabilization/i);
  assert.doesNotMatch(insured.triggers[0].summary, /cannot bypass/i);
  assert.match(insured.warnings.join(' '), /consent/i);
  const selfPay = billing.checkNoSurprisesAct({ ...events, coverage: 'self-pay' });
  assert.deepEqual(selfPay.triggers.map((item) => item.code), ['NSA_GOOD_FAITH_ESTIMATE']);
  assert.match(selfPay.triggers[0].citation, /300gg-137/);
  assert.match(selfPay.triggers[0].citation, /149\.620/);
  assert.match(selfPay.complaintUrl, /cms\.gov\/.*dispute-bill$/);
});

test('the local letter requests an explanation and never claims to initiate a federal dispute', () => {
  const packet = billing.generateDisputePacket({ nsaResult: review() });
  assert.match(packet, /300gg-137/);
  assert.match(packet, /does not (?:start|initiate|open) a federal dispute/i);
  assert.doesNotMatch(packet, /protections appear to apply|balance-billing notice|680\.01|280\.01|2026-08-13/i);
  assert.doesNotMatch(billing.generateDisputePacket({ nsaResult: review({ bill: '680' }) }), /300gg-137/);
});
