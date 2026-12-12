/**
 * Pure hospital bill-fighting engine: HHS Federal Poverty Level math,
 * IRS 501(r) charity care eligibility screening, CMS price benchmark audits,
 * federal No Surprises Act flags, and local dispute packet generation.
 * Zero DOM or Node dependencies so the exact same module runs in Node tests
 * and in the browser UI.
 */

export const BILL_FIGHTER_DISCLAIMER =
  'Informational tool, not legal or medical advice — all calculations run locally in your browser.';

export const DEFAULT_FPL_YEAR = '2026';

export const HHS_FPL_GUIDELINES = Object.freeze({
  '2026': Object.freeze({
    year: '2026',
    noticeUrl: 'https://www.govinfo.gov/content/pkg/FR-2026-01-15/pdf/2026-00760.pdf',
    sourceUrl: 'https://aspe.hhs.gov/topics/poverty-economic-mobility/poverty-guidelines',
    contiguous: Object.freeze({ base1: 15960, perAdditional: 5680 }),
    AK: Object.freeze({ base1: 19950, perAdditional: 7100 }),
    HI: Object.freeze({ base1: 18360, perAdditional: 6530 })
  }),
  '2025': Object.freeze({
    year: '2025',
    noticeUrl: 'https://www.govinfo.gov/content/pkg/FR-2025-01-17/pdf/2025-01377.pdf',
    sourceUrl: 'https://www.govinfo.gov/content/pkg/FR-2025-01-17/pdf/2025-01377.pdf',
    contiguous: Object.freeze({ base1: 15650, perAdditional: 5500 }),
    AK: Object.freeze({ base1: 19550, perAdditional: 6880 }),
    HI: Object.freeze({ base1: 17990, perAdditional: 6330 })
  })
});

export const GUIDANCE_CHECKED_AT = '2026-12-11';
export const ASSISTANCE_SOURCES = Object.freeze({
  policy: 'https://www.irs.gov/charities-non-profits/financial-assistance-policy-and-emergency-medical-care-policy-section-501r4',
  charges: 'https://www.irs.gov/charities-non-profits/limitation-on-charges-section-501r5',
  collections: 'https://www.irs.gov/charities-non-profits/billing-and-collections-section-501r6'
});

const LOWER_48_DC = new Set(
  'AL AZ AR CA CO CT DE DC FL GA ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY 48DC'.split(' ')
);

export function getFplRegion(stateCode) {
  const code = String(stateCode ?? '').trim().toUpperCase();
  if (code === 'AK' || code === 'ALASKA') return 'AK';
  if (code === 'HI' || code === 'HAWAII') return 'HI';
  return LOWER_48_DC.has(code) ? 'contiguous' : null;
}

// Accept a real zero and at most two decimal places. Empty HTML controls
// must never be interpreted as a zero-dollar income or a zero-dollar bill.
function usdCents(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value).trim();
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function getFplThreshold(householdSize, stateCode, year = DEFAULT_FPL_YEAR) {
  const region = getFplRegion(stateCode);
  const table = HHS_FPL_GUIDELINES[year];
  const band = table?.[region];
  if (!band || !/^\d+$/.test(String(householdSize).trim())) return null;
  const size = Number(householdSize);
  if (!Number.isSafeInteger(size) || size < 1) return null;
  const amount = band.base1 + (size - 1) * band.perAdditional;
  return Number.isSafeInteger(amount * 100) ? amount : null;
}

export function calculateFplPct({ householdSize, annualIncome, state, year = DEFAULT_FPL_YEAR } = {}) {
  const incomeCents = usdCents(annualIncome);
  const fplDollars = getFplThreshold(householdSize, state, year);
  if (incomeCents === null || fplDollars === null) return null;
  const table = HHS_FPL_GUIDELINES[year];
  const exactPct = incomeCents / fplDollars;
  return {
    year: table.year,
    region: getFplRegion(state),
    state: String(state).trim().toUpperCase(),
    householdSize: Number(householdSize),
    annualIncome: incomeCents / 100,
    fplDollars,
    fplPct: Math.round(exactPct * 10) / 10,
    fplPctExact: exactPct,
    sourceUrl: table.sourceUrl,
    noticeUrl: table.noticeUrl
  };
}

function fmtUsdExact(value) {
  if (!Number.isFinite(value)) return 'N/A';
  return value.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: value % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2
  });
}

function pctDiff(billed, benchmark) {
  if (!Number.isFinite(billed) || !Number.isFinite(benchmark) || benchmark <= 0) return null;
  return Math.round(((billed - benchmark) / benchmark) * 1000) / 10;
}

export function auditBillCharge({ billedAmount, procedure, confirmedMatch = true } = {}) {
  const cents = usdCents(billedAmount);
  if (confirmedMatch !== true || cents === null || !procedure) return null;
  const billed = cents / 100;
  const price = (value) => Number.isFinite(value) && value >= 0 ? value : null;
  const cash = price(procedure.cash);
  const min = price(procedure.min);
  const max = price(procedure.max);
  const gross = price(procedure.gross);
  if ([cash, min, max, gross].every((value) => value === null)) return null;

  const difference = (value) => value === null ? null : (cents - Math.round(value * 100)) / 100;
  const overCashDollars = difference(cash);
  const overCashPct = cash !== null ? pctDiff(billed, cash) : null;
  const ratioToCash = cash !== null && cash > 0 ? Math.round((billed / cash) * 100) / 100 : null;

  const overMinDollars = difference(min);
  const overMinPct = min !== null ? pctDiff(billed, min) : null;

  const overMaxDollars = difference(max);
  const overMaxPct = max !== null ? pctDiff(billed, max) : null;

  const vsGrossDollars = difference(gross);
  const vsGrossPct = gross !== null ? pctDiff(billed, gross) : null;

  const flags = [];
  if (gross !== null && billed > gross) flags.push('EXCEEDS_GROSS_CHARGE');
  if (max !== null && billed > max) flags.push('EXCEEDS_MAX_NEGOTIATED');
  if (cash !== null && billed > cash) flags.push('ABOVE_CASH_RATE');
  if (cash !== null && billed <= cash) flags.push('WITHIN_CASH_BENCHMARK');

  return {
    code: String(procedure.code ?? ''),
    label: String(procedure.label ?? ''),
    billedAmount: billed,
    benchmarks: { cash, min, max, gross },
    overCashDollars,
    overCashPct,
    ratioToCash,
    overMinDollars,
    overMinPct,
    overMaxDollars,
    overMaxPct,
    vsGrossDollars,
    vsGrossPct,
    flags
  };
}

// Policy provenance, links and application instructions are available even
// when a visitor does not supply any household information.
export function getAssistanceGuide(policy = {}) {
  const is501r = policy.tax_status === 'nonprofit_501r';
  const verified = policy.fap_verified === true;
  const threshold = (n) => verified && Number.isFinite(n) && n >= 0 ? n : null;
  const statutoryRights = is501r ? [
    'For hospitals subject to IRS Section 501(r), ask for the financial assistance policy, application and list of covered providers. Separate clinician bills may have different rules.',
    'The application period generally extends at least 240 days after the first post-discharge bill is provided. It may be longer. Ask the hospital for the date that applies to your care.',
    'Before most extraordinary collection actions, the hospital generally must wait at least 120 days after that first statement. Separate written notice is generally required at least 30 days before the action.',
    'A timely, complete application requires the hospital to suspend extraordinary collection actions while it decides. If paperwork is incomplete, ask what to send and when.',
    'For eligible patients, emergency and other medically necessary care is subject to a limit based on amounts generally billed to insured patients.'
  ] : [];
  return {
    taxStatus: policy.tax_status || null,
    freeCareFplPct: threshold(policy.free_care_fpl_pct),
    discountFplPct: threshold(policy.discount_fpl_pct),
    applicationWindowDays: verified ? policy.application_window_days ?? null : null,
    statutoryFloorDays: is501r ? 240 : null,
    agbCapApplies: verified && policy.agb_cap_applies === true,
    fapUrl: policy.fap_url || null,
    sourceUrl: policy.source_url || null,
    sourceSha256: policy.source_sha256 || null,
    policyVerifiedAt: verified ? policy.verified_at || null : null,
    guidanceCheckedAt: GUIDANCE_CHECKED_AT,
    notes: policy.notes || '',
    statutoryRights
  };
}

export function screenCharityCare({ policy, householdSize, annualIncome, state, year = DEFAULT_FPL_YEAR } = {}) {
  if (!policy || typeof policy !== 'object') return null;
  const fpl = calculateFplPct({ householdSize, annualIncome, state, year });
  if (!fpl) return null;
  const guide = getAssistanceGuide(policy);
  // FPL dollars times the recorded percentage gives a threshold in cents.
  // A rounded percentage is suitable for display only.
  const limit = (pct) => pct === null ? null : Math.round(fpl.fplDollars * pct);
  const free = limit(guide.freeCareFplPct);
  const discount = limit(guide.discountFplPct);
  const income = usdCents(annualIncome);
  const summary = 'Annual income of ' + fmtUsdExact(fpl.annualIncome) + ' is about ' + fpl.fplPct +
    '% of the ' + fpl.year + ' HHS guideline of ' + fmtUsdExact(fpl.fplDollars) +
    ' for a household of ' + fpl.householdSize + '.';

  // Keep existing tier IDs for consumers. The labels describe comparisons,
  // never eligibility decisions. The hospital determines covered services.
  let tier = 'policy_manual_check';
  let headline = 'No income threshold recorded. Ask the hospital for its current policy.';
  if (policy.tax_status === 'for_profit' && !guide.fapUrl) {
    tier = 'no_501r_policy';
    headline = 'No policy link recorded. Ask billing about financial assistance and self-pay options.';
  } else if (free !== null && income <= free) {
    tier = 'free_care_likely';
    headline = 'At or below the recorded free care threshold';
  } else if (discount !== null && income <= discount) {
    tier = 'discount_care_likely';
    headline = 'Within the recorded discount threshold';
  } else if (free !== null || discount !== null) {
    tier = 'above_standard_fpl';
    headline = 'Above the recorded threshold. Ask about hardship assistance.';
  }
  return {
    ...guide, fpl, tier, headline, summary,
    freeCareIncome: free === null ? null : free / 100,
    discountIncome: discount === null ? null : discount / 100
  };
}

export const BILLING_RIGHTS = Object.freeze({
  insured: 'https://www.cms.gov/initiatives/your-patient-rights/medical-bill-rights/know-your-rights/insurance',
  selfPay: 'https://www.cms.gov/initiatives/your-patient-rights/medical-bill-rights/know-your-rights/without-insurance',
  dispute: 'https://www.cms.gov/initiatives/your-patient-rights/medical-bill-rights/get-help/dispute-bill',
  rule: 'https://www.ecfr.gov/current/title-45/subtitle-A/subchapter-B/part-149/subpart-G/section-149.620'
});

function localCalendarDate() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

const DAY_MS = 86400000;
function calendarDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const utc = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 10) !== value) return null;
  return utc / DAY_MS;
}

// CMS consumer guidance asks for the printed date. The federal regulation
// addresses receipt. Show an early planning marker, never a filing decision.
export function compareGoodFaithEstimate({
  estimate, bill, sameProvider, writtenEstimate, toldProvider, recentCare,
  initialBillDate, today = localCalendarDate()
} = {}) {
  const result = { difference: null, calendarDays: null, planningDate: null };
  const step = (status, nextStep) => ({ ...result, status, nextStep });
  if (sameProvider !== true) {
    return step('check-provider', 'Match one provider or facility on both documents. Compare other providers separately.');
  }
  const estimated = usdCents(estimate);
  const billed = usdCents(bill);
  if (estimated === null || billed === null) {
    return step('check-amounts', 'Enter both totals in dollars and cents. Leave missing amounts blank.');
  }
  const difference = billed - estimated;
  result.difference = difference / 100;
  if (difference < 40000) {
    return step('below-amount', 'The difference is below the $400 test. Ask for an itemized bill if a charge looks wrong.');
  }
  if (writtenEstimate !== true || toldProvider !== true || recentCare !== true) {
    return step('check-history', 'Check the care date, your self-pay notice and the written estimate with CMS before relying on this comparison.');
  }
  const issued = calendarDay(initialBillDate);
  const now = calendarDay(today);
  if (issued === null || now === null || issued > now || initialBillDate < '2022-01-01') {
    return step('check-date', 'Check the date on the initial bill, from January 1, 2022 through today. Contact CMS promptly if you are unsure.');
  }
  result.calendarDays = now - issued;
  result.planningDate = new Date((issued + 120) * DAY_MS).toISOString().slice(0, 10);
  if (result.calendarDays > 120) {
    return step('check-timing', 'The printed date is over 120 days ago. Contact CMS promptly about receipt timing and options.');
  }
  return step('review-with-cms', 'The amount reaches the $400 test. Review the other conditions with CMS now. Keep the estimate and first bill together.');
}

export function checkNoSurprisesAct({
  coverage, estimate, isEmergency = false, isAirAmbulance = false,
  isOonAtInNetworkFacility = false, isUninsuredOverGfe = false, hasConsentWaiverSigned = false
} = {}) {
  const triggers = [];
  const warnings = [];
  // Existing integrations can still supply prompts without a coverage field.
  // The interactive tool always requires a separate path for each type of bill.
  const legacy = coverage === undefined;
  const insured = legacy || coverage === 'private';
  const comparison = coverage === 'self-pay' ? compareGoodFaithEstimate(estimate) : null;

  if (insured && isEmergency) {
    triggers.push({
      code: 'NSA_EMERGENCY',
      citation: '42 U.S.C. §§ 300gg-111(a), 300gg-131',
      title: 'Emergency care',
      summary: 'Ask the plan to check in-network cost sharing for covered emergency care. Special notice and consent conditions can apply to post-stabilization services.'
    });
  }
  if (insured && isAirAmbulance) {
    triggers.push({
      code: 'NSA_AIR_AMBULANCE',
      citation: '42 U.S.C. §§ 300gg-112, 300gg-135',
      title: 'Out-of-network air ambulance',
      summary: 'For covered air transport, check whether the plan used in-network cost sharing. Ground ambulance rules differ.'
    });
  }
  if (insured && isOonAtInNetworkFacility) {
    triggers.push({
      code: 'NSA_OON_AT_IN_NETWORK_FACILITY',
      citation: '42 U.S.C. §§ 300gg-111(b), 300gg-132',
      title: 'Out-of-network clinician at an in-network facility',
      summary: 'Check whether network protections apply. A notice and consent form cannot waive protections for certain services such as anesthesiology and radiology.'
    });
  }
  if (comparison?.status === 'review-with-cms' || (legacy && isUninsuredOverGfe)) {
    triggers.push({
      code: 'NSA_GOOD_FAITH_ESTIMATE',
      citation: '42 U.S.C. §§ 300gg-136, 300gg-137 and 45 CFR § 149.620',
      title: 'Self-pay estimate review',
      summary: 'Ask why charges differ from the written good faith estimate for this provider. Check the separate federal patient-provider dispute process with CMS.'
    });
  }
  if (insured && hasConsentWaiverSigned) {
    warnings.push('Request a copy of the notice and consent form. Ask your plan whether consent was permitted for these services and whether the timing and other requirements were met.');
  }
  return {
    protected: triggers.length > 0, // legacy indicator for review prompts only
    triggers, warnings, comparison,
    complaintUrl: comparison || (legacy && isUninsuredOverGfe) ? BILLING_RIGHTS.dispute : BILLING_RIGHTS.insured
  };
}

function letterField(value, placeholder) {
  const oneLine = String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
  return oneLine.slice(0, 120) || placeholder;
}

export function generateDisputePacket({
  hospital, policy, audit, nsaResult, includeIdentifiers = false,
  patientName, accountNumber, serviceDate, todayDate = null
} = {}) {
  if (hospital?.hospital_id && policy?.hospital_id && hospital.hospital_id !== policy.hospital_id) policy = null;
  const dateLabel = todayDate || localCalendarDate();
  const hospitalName = hospital?.hospital_name || hospital?.name || policy?.hospital_name || '[HOSPITAL NAME]';
  const cityState = [hospital?.city, hospital?.state || policy?.state].filter(Boolean).join(', ');
  const mrfUrl = hospital?.source_url;
  const recordDate = hospital?.record_date || 'date unknown';
  const include = includeIdentifiers === true;
  const name = letterField(include ? patientName : null, '[YOUR FULL NAME]');
  const account = letterField(include ? accountNumber : null, '[PATIENT ACCOUNT / CLAIM NUMBER]');
  const service = include && calendarDay(serviceDate) !== null && serviceDate <= dateLabel
    ? serviceDate : '[DATE OF SERVICE]';

  const lines = [
    dateLabel, 'Patient Financial Services / Billing Department',
    hospitalName + (cityState ? ' (' + cityState + ')' : ''),
    'Patient or guarantor — ' + name, 'Account or claim — ' + account, 'Date of service — ' + service, '',
    'Request for an itemized bill and financial assistance information', '',
    'Dear Patient Financial Services Team,', '',
    'Please review this account and let me know whether you can pause collection activity while you respond.', '',
    '1. ITEMIZED STATEMENT AND CHARGE REVIEW',
    'Please send an itemized statement with service dates, billing codes, units, facility fees, payments, insurance adjustments and the remaining balance. Please identify any separately billed providers.'
  ];

  if (audit) {
    const price = audit.benchmarks;
    lines.push('', 'For CPT ' + audit.code + (audit.label ? ' (' + audit.label + ')' : '') +
      ', the facility charge I entered is ' + fmtUsdExact(audit.billedAmount) + '.');
    lines.push('Please confirm whether the service, setting, units and included fees match the hospital’s public price record.');
    if (price.cash !== null) lines.push('- Published cash price ' + fmtUsdExact(price.cash));
    if (price.gross !== null) lines.push('- Gross charge before discounts ' + fmtUsdExact(price.gross));
    if (price.min !== null) lines.push('- Lowest recorded negotiated rate ' + fmtUsdExact(price.min));
    if (price.max !== null) lines.push('- Highest recorded negotiated rate ' + fmtUsdExact(price.max));
    lines.push('Please explain which rate and adjustments applied to my account and how my balance was calculated.');
  }

  // A request for documents is separate from applying. Leave income and
  // household details in the local comparison, outside the outgoing letter.
  lines.push('');
  lines.push('2. FINANCIAL ASSISTANCE INFORMATION');
  lines.push('Please send your current financial assistance policy, application form, deadline, list of covered providers and instructions for submitting supporting documents securely.');
  if (policy?.tax_status === 'nonprofit_501r') {
    lines.push('Please explain how IRS Section 501(r) applies to this account, including any limit on charges for eligible patients. Please confirm how to complete an application and how its review would affect collections.');
  } else {
    lines.push('Please explain any available hardship, self-pay discount or payment plan options and how to request them.');
  }
  if (policy?.fap_url) lines.push('Financial assistance information: ' + policy.fap_url);

  if (nsaResult?.triggers?.length) {
    lines.push('');
    lines.push('3. REQUEST FOR BILLING REVIEW');
    lines.push('Please explain how you evaluated the following billing questions on my account.');
    for (const t of nsaResult.triggers) lines.push('- ' + t.title + ' (' + t.citation + ')');
    if (nsaResult.triggers.some(t => t.code === 'NSA_GOOD_FAITH_ESTIMATE')) {
      lines.push('Please reconcile the itemized charges with the written good faith estimate for your services. This letter does not start a federal dispute.');
    }
    if (nsaResult.warnings?.length) lines.push('Please provide a copy of any notice and consent documents used in determining my charges.');
    lines.push('CMS guidance reviewed ' + GUIDANCE_CHECKED_AT + ' — ' + nsaResult.complaintUrl);
  }

  if ((mrfUrl && audit) || policy?.source_url || policy?.tax_status === 'nonprofit_501r') lines.push('', 'SOURCES FOR THIS REQUEST');
  if (mrfUrl && audit) {
    lines.push('- Hospital price file, atlas record dated ' + recordDate + ' — ' + mrfUrl);
    lines.push('- Federal charge definitions — https://www.ecfr.gov/current/title-45/subtitle-A/subchapter-E/part-180/subpart-A/section-180.20');
  }
  if (policy?.tax_status === 'nonprofit_501r') {
    lines.push('- IRS Section 501(r) financial assistance policies, reviewed ' + GUIDANCE_CHECKED_AT + ' — ' + ASSISTANCE_SOURCES.policy);
  }
  if (policy?.source_url) {
    const label = policy.fap_url ? 'Financial assistance source' : 'Billing page';
    lines.push(
      `- ${label} (recorded ${policy.verified_at || 'date unknown'}) — ${policy.source_url}` +
        (policy?.source_sha256 ? ` (SHA-256: ${policy.source_sha256})` : '')
    );
  }
  lines.push('');
  lines.push('Please confirm receipt in writing and tell me if you need more information.');
  lines.push('');
  lines.push('Sincerely,');
  lines.push(name);
  lines.push('');
  lines.push(`[Generated locally via US Hospital Price Atlas Bill-Fighter — ${BILL_FIGHTER_DISCLAIMER}]`);

  return lines.join('\n');
}
