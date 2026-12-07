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
    sourceUrl: 'https://aspe.hhs.gov/topics/poverty-economic-mobility/poverty-guidelines',
    contiguous: Object.freeze({ base1: 15960, perAdditional: 5680 }),
    AK: Object.freeze({ base1: 19950, perAdditional: 7100 }),
    HI: Object.freeze({ base1: 18360, perAdditional: 6530 })
  }),
  '2025': Object.freeze({
    year: '2025',
    sourceUrl: 'https://www.govinfo.gov/content/pkg/FR-2025-01-17/pdf/2025-01377.pdf',
    contiguous: Object.freeze({ base1: 15650, perAdditional: 5500 }),
    AK: Object.freeze({ base1: 19550, perAdditional: 6880 }),
    HI: Object.freeze({ base1: 17990, perAdditional: 6330 })
  })
});

export function getFplRegion(stateCode) {
  const code = String(stateCode ?? '').trim().toUpperCase();
  if (code === 'AK' || code === 'ALASKA') return 'AK';
  if (code === 'HI' || code === 'HAWAII') return 'HI';
  return 'contiguous';
}

export function getFplThreshold(householdSize, stateCode = 'TX', year = DEFAULT_FPL_YEAR) {
  const table = HHS_FPL_GUIDELINES[String(year ?? DEFAULT_FPL_YEAR)];
  if (!table) return null;
  const parsedSize = Number(householdSize);
  if (!Number.isFinite(parsedSize) || parsedSize < 1) return null;
  const size = Math.floor(parsedSize);
  const region = getFplRegion(stateCode);
  const band = table[region];
  return band.base1 + (size - 1) * band.perAdditional;
}

export function calculateFplPct({
  householdSize,
  annualIncome,
  state = 'TX',
  year = DEFAULT_FPL_YEAR
} = {}) {
  const table = HHS_FPL_GUIDELINES[String(year ?? DEFAULT_FPL_YEAR)];
  if (!table) return null;
  const income = Number(annualIncome);
  if (!Number.isFinite(income) || income < 0) return null;
  const size = Number(householdSize);
  if (!Number.isFinite(size) || size < 1) return null;

  const region = getFplRegion(state);
  const fplDollars = getFplThreshold(size, state, year);
  if (!fplDollars) return null;

  const exactPct = (income / fplDollars) * 100;
  const fplPct = Math.round(exactPct * 10) / 10;

  return {
    year: table.year,
    region,
    state: String(state || 'TX').trim().toUpperCase(),
    householdSize: Math.floor(size),
    annualIncome: Math.round(income * 100) / 100,
    fplDollars,
    fplPct,
    fplPctExact: exactPct,
    sourceUrl: table.sourceUrl
  };
}

function fmtUsd(value) {
  if (!Number.isFinite(value)) return 'N/A';
  return '$' + Math.round(value).toLocaleString('en-US');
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

export function auditBillCharge({ billedAmount, procedure } = {}) {
  const billed = Number(billedAmount);
  if (!Number.isFinite(billed) || billed < 0 || !procedure || typeof procedure !== 'object') {
    return null;
  }

  const cash = Number.isFinite(procedure.cash) ? procedure.cash : null;
  const min = Number.isFinite(procedure.min) ? procedure.min : null;
  const max = Number.isFinite(procedure.max) ? procedure.max : null;
  const gross = Number.isFinite(procedure.gross) ? procedure.gross : null;

  const overCashDollars = cash !== null ? Math.round((billed - cash) * 100) / 100 : null;
  const overCashPct = cash !== null ? pctDiff(billed, cash) : null;
  const ratioToCash = cash !== null && cash > 0 ? Math.round((billed / cash) * 100) / 100 : null;

  const overMinDollars = min !== null ? Math.round((billed - min) * 100) / 100 : null;
  const overMinPct = min !== null ? pctDiff(billed, min) : null;

  const overMaxDollars = max !== null ? Math.round((billed - max) * 100) / 100 : null;
  const overMaxPct = max !== null ? pctDiff(billed, max) : null;

  const vsGrossDollars = gross !== null ? Math.round((billed - gross) * 100) / 100 : null;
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

export function screenCharityCare({
  policy,
  householdSize,
  annualIncome,
  state = 'TX',
  year = DEFAULT_FPL_YEAR
} = {}) {
  if (!policy || typeof policy !== 'object') return null;

  const fpl = calculateFplPct({
    householdSize,
    annualIncome,
    state: state || policy.state || 'TX',
    year
  });
  if (!fpl) return null;

  const is501r = policy.tax_status === 'nonprofit_501r';
  const statutoryFloorDays = is501r ? 240 : null;
  const windowDays =
    typeof policy.application_window_days === 'number'
      ? policy.application_window_days
      : statutoryFloorDays;

  const freePct = typeof policy.free_care_fpl_pct === 'number' ? policy.free_care_fpl_pct : null;
  const discPct = typeof policy.discount_fpl_pct === 'number' ? policy.discount_fpl_pct : null;

  const statutoryRights = [];
  if (is501r) {
    statutoryRights.push(
      'IRS Section 501(r) (26 CFR 1.501(r)-4 to -6) requires written Financial Assistance Policies for nonprofit hospitals.'
    );
    statutoryRights.push(
      `Minimum 240-day application period from the first post-discharge billing statement (26 CFR 1.501(r)-6).${
        windowDays && windowDays > 240 ? ` This hospital policy specifies ${windowDays} days.` : ''
      }`
    );
    statutoryRights.push(
      'Extraordinary collection actions (credit reporting, lawsuits, wage garnishment) require 120+ days notice after initial bill and must stop while a 501(r) application is pending.'
    );
  }
  if (policy.agb_cap_applies) {
    statutoryRights.push(
      'AGB cap applies (26 CFR 1.501(r)-5): FAP-eligible patients cannot be charged more than Amounts Generally Billed to insured patients for emergency or medically necessary care.'
    );
  }

  let tier = 'policy_manual_check';
  let headline = 'Check hospital Financial Assistance Policy & hardship rules';
  let summary = '';

  if (policy.tax_status === 'for_profit' && !policy.fap_url) {
    tier = 'no_501r_policy';
    headline = 'For-profit facility — no IRS 501(r) Financial Assistance Policy published';
    summary =
      `Household income is ${fpl.fplPct}% of the ${fpl.year} HHS FPL (${fmtUsd(fpl.fplDollars)} for household of ${fpl.householdSize}). ` +
      'This hospital does not publish an IRS 501(r) charity care policy on its website. Focus on itemized billing audit, published CMS cash price negotiation, and No Surprises Act checks.';
  } else if (freePct !== null && fpl.fplPctExact <= freePct) {
    tier = 'free_care_likely';
    headline = `Likely eligible for 100% free care (income ${fpl.fplPct}% <= ${freePct}% FPL)`;
    summary =
      `At ${fmtUsd(fpl.annualIncome)}/yr for a household of ${fpl.householdSize} in ${fpl.state} ` +
      `(${fpl.fplPct}% of ${fpl.year} HHS FPL), household income falls within this hospital's verified ${freePct}% FPL free-care threshold` +
      (is501r ? ' under IRS 501(r).' : ' under hospital policy.');
  } else if (discPct !== null && fpl.fplPctExact <= discPct) {
    tier = 'discount_care_likely';
    headline = `Likely eligible for financial assistance discount (income ${fpl.fplPct}% <= ${discPct}% FPL)`;
    summary =
      `At ${fmtUsd(fpl.annualIncome)}/yr for a household of ${fpl.householdSize} in ${fpl.state} ` +
      `(${fpl.fplPct}% of ${fpl.year} HHS FPL), household income is above free care` +
      (freePct !== null ? ` (${freePct}% FPL)` : '') +
      ` and within the verified ${discPct}% FPL discount threshold` +
      (policy.agb_cap_applies ? ', with charges capped at Amounts Generally Billed (AGB).' : '.');
  } else if (freePct === null && discPct === null) {
    tier = 'policy_manual_check';
    headline = 'Official FPL thresholds require direct review of hospital policy';
    summary =
      `Household income is ${fpl.fplPct}% of ${fpl.year} HHS FPL (${fmtUsd(fpl.fplDollars)} for household of ${fpl.householdSize}). ` +
      'Exact numeric FPL cutoffs were not directly confirmed in machine-readable form for this hospital; review the official policy link and submit a 501(r) financial assistance application if experiencing financial hardship.';
  } else {
    tier = 'above_standard_fpl';
    headline = `Above standard FPL cutoff (${fpl.fplPct}% > ${discPct ?? freePct}% FPL) — check hardship / self-pay rules`;
    summary =
      `At ${fmtUsd(fpl.annualIncome)}/yr (${fpl.fplPct}% of ${fpl.year} HHS FPL), household income exceeds the standard ${discPct ?? freePct}% FPL threshold. ` +
      'Many hospitals still offer catastrophic/medical-indigence waivers when medical bills exceed a percentage of income, or uninsured self-pay discounts benchmarked to CMS cash prices.';
  }

  return {
    tier,
    headline,
    summary,
    fpl,
    taxStatus: policy.tax_status,
    freeCareFplPct: freePct,
    discountFplPct: discPct,
    applicationWindowDays: windowDays,
    statutoryFloorDays,
    agbCapApplies: Boolean(policy.agb_cap_applies),
    fapUrl: policy.fap_url || null,
    sourceUrl: policy.source_url || null,
    sourceSha256: policy.source_sha256 || null,
    notes: policy.notes || '',
    statutoryRights
  };
}

export function checkNoSurprisesAct({
  isEmergency = false,
  isAirAmbulance = false,
  isOonAtInNetworkFacility = false,
  isUninsuredOverGfe = false,
  hasConsentWaiverSigned = false
} = {}) {
  const triggers = [];
  const warnings = [];

  if (isEmergency) {
    triggers.push({
      code: 'NSA_EMERGENCY',
      citation: '42 U.S.C. § 300gg-111(a)',
      title: 'Emergency Care Balance-Billing Ban',
      summary:
        'Federal law prohibits out-of-network emergency departments and providers from balance billing patients above in-network cost-sharing, and prohibits prior authorization requirements. Post-stabilization waivers cannot bypass emergency protections.'
    });
  }

  if (isAirAmbulance) {
    triggers.push({
      code: 'NSA_AIR_AMBULANCE',
      citation: '42 U.S.C. § 300gg-112',
      title: 'Out-of-Network Air Ambulance Protection',
      summary:
        'Privately insured patients are protected from surprise balance bills for out-of-network air ambulance transports and only owe in-network cost-sharing amounts (ground ambulance is covered only where state law applies).'
    });
  }

  if (isOonAtInNetworkFacility) {
    const ancillaryText = hasConsentWaiverSigned
      ? 'If you were given a notice-and-consent form, note that consent waivers are INVALID for emergency care and for ancillary specialists (anesthesiology, radiology, pathology, neonatology, assistant surgeons, hospitalists, or diagnostic labs) or when no in-network option was available.'
      : 'Out-of-network providers delivering non-emergency care at an in-network hospital or ambulatory surgical center cannot balance bill above in-network cost-sharing without valid written notice and consent meeting strict federal rules (never valid for ancillary specialists).';

    triggers.push({
      code: 'NSA_OON_AT_IN_NETWORK_FACILITY',
      citation: '42 U.S.C. § 300gg-111(b)',
      title: 'Out-of-Network Provider at In-Network Hospital',
      summary: ancillaryText
    });
  }

  if (isUninsuredOverGfe) {
    triggers.push({
      code: 'NSA_GOOD_FAITH_ESTIMATE',
      citation: '42 U.S.C. § 300gg-136',
      title: 'Uninsured / Self-Pay Good Faith Estimate Dispute ($400+ Rule)',
      summary:
        'Uninsured and self-pay patients billed at least $400 above a written Good Faith Estimate can trigger the federal Patient-Provider Dispute Resolution (PPDR) process within 120 calendar days of receiving the initial bill.'
    });
  }

  if (hasConsentWaiverSigned && !isEmergency && !isOonAtInNetworkFacility) {
    warnings.push(
      'You indicated a consent waiver was signed. Check whether the provider was an ancillary specialist (radiology, anesthesia, pathology, ER) or delivered emergency care — federal law bars waivers in those situations.'
    );
  }

  return {
    protected: triggers.length > 0,
    triggers,
    warnings,
    complaintUrl: 'https://www.cms.gov/nosurprises/consumers'
  };
}

export function generateDisputePacket({
  hospital,
  policy,
  audit,
  charityResult,
  nsaResult,
  patientName = '[YOUR FULL NAME]',
  accountNumber = '[PATIENT ACCOUNT / CLAIM NUMBER]',
  serviceDate = '[DATE OF SERVICE]',
  todayDate = null
} = {}) {
  const dateLabel = todayDate || new Date().toISOString().slice(0, 10);
  const hospitalName = hospital?.name || policy?.hospital_name || '[HOSPITAL NAME]';
  const cityState = [hospital?.city, hospital?.state || policy?.state].filter(Boolean).join(', ');
  const mrfUrl = hospital?.source_url || '(not recorded)';
  const mrfDate = hospital?.last_updated || 'N/A';

  const lines = [];
  lines.push(`Date: ${dateLabel}`);
  lines.push(`To: Patient Financial Services / Billing Department`);
  lines.push(`${hospitalName}${cityState ? ' (' + cityState + ')' : ''}`);
  lines.push(`Patient / Guarantor: ${patientName}`);
  lines.push(`Account / Claim Reference: ${accountNumber}`);
  lines.push(`Date(s) of Service: ${serviceDate}`);
  lines.push('');

  const subjectParts = ['Request for Itemized Bill'];
  if (audit) subjectParts.push(`CMS Price Benchmark Audit (CPT ${audit.code})`);
  if (charityResult && (policy?.tax_status === 'nonprofit_501r' || policy?.fap_url)) {
    subjectParts.push(
      policy?.tax_status === 'nonprofit_501r'
        ? 'IRS 501(r) Financial Assistance Screening'
        : 'Financial Assistance Review'
    );
  }
  if (nsaResult?.protected) subjectParts.push('Federal No Surprises Act Notice');

  lines.push(`RE: ${subjectParts.join(' & ')}`);
  lines.push('');
  lines.push('Dear Patient Financial Services Team,');
  lines.push('');
  lines.push(
    `I am writing regarding the balance billed for services rendered at ${hospitalName} on ${serviceDate} (Account: ${accountNumber}). ` +
      'Please place a temporary hold on billing escalation, interest, or external collections while the requests below are reviewed.'
  );
  lines.push('');

  // Section 1: Itemized bill & CMS benchmark audit
  lines.push('1. FORMAL REQUEST FOR COMPLETE ITEMIZED STATEMENT & CODING REVIEW');
  lines.push(
    'Please provide a complete, line-item itemized statement showing every CPT/HCPCS code, ICD-10 diagnosis code, NDC drug code, and revenue code billed, along with documentation supporting any facility fees.'
  );

  if (audit) {
    lines.push('');
    lines.push(
      `CMS Hospital Price Transparency Benchmark Comparison (45 CFR Part 180) for CPT ${audit.code} (${audit.label}):`
    );
    lines.push(`- Billed / Quoted Charge Entered: ${fmtUsdExact(audit.billedAmount)}`);
    if (audit.benchmarks.cash !== null) {
      const diffTxt =
        audit.overCashDollars > 0
          ? ` (+${fmtUsdExact(audit.overCashDollars)} / +${audit.overCashPct}% above published cash rate)`
          : ' (at or below published cash rate)';
      lines.push(`- Hospital Published Discounted Cash Price: ${fmtUsdExact(audit.benchmarks.cash)}${diffTxt}`);
    }
    if (audit.benchmarks.min !== null && audit.benchmarks.max !== null) {
      lines.push(
        `- Hospital Published Negotiated Insurer Range: ${fmtUsdExact(audit.benchmarks.min)} to ${fmtUsdExact(audit.benchmarks.max)}`
      );
      if (audit.overMaxDollars !== null && audit.overMaxDollars > 0) {
        lines.push(
          `  * Note: The billed amount exceeds the hospital's highest published commercial negotiated rate by ${fmtUsdExact(audit.overMaxDollars)}.`
        );
      }
    }
    if (audit.benchmarks.gross !== null) {
      lines.push(`- Hospital Published Gross Charge: ${fmtUsdExact(audit.benchmarks.gross)}`);
    }
    lines.push(
      `Source: ${hospitalName} CMS machine-readable price transparency file (dated ${mrfDate}): ${mrfUrl}`
    );
    if (audit.benchmarks.cash !== null && audit.billedAmount > audit.benchmarks.cash) {
      lines.push(
        `Request: If no third-party insurer adjustment has already reduced my balance below ${fmtUsdExact(audit.benchmarks.cash)}, please adjust the patient responsibility to at most your published discounted cash rate of ${fmtUsdExact(audit.benchmarks.cash)}.`
      );
    }
  }

  // Section 2: 501(r) / Charity Care
  lines.push('');
  lines.push(
    policy?.tax_status === 'nonprofit_501r'
      ? '2. IRS SECTION 501(r) FINANCIAL ASSISTANCE APPLICATION & COLLECTION HOLD'
      : '2. FINANCIAL ASSISTANCE & CASH-RATE ADJUSTMENT REQUEST'
  );

  if (charityResult && policy?.tax_status === 'for_profit' && !policy?.fap_url) {
    lines.push(
      `${hospitalName} operates as a for-profit hospital without a published IRS 501(r) charity care policy. ` +
        'Accordingly, I request consideration for your prompt-pay / uninsured self-pay discount aligned with your published CMS cash price benchmark and an interest-free payment plan.'
    );
  } else {
    if (policy?.tax_status === 'nonprofit_501r') {
      const windowTxt = charityResult?.applicationWindowDays ?? 240;
      lines.push(
        `Under IRS Section 501(r) (26 CFR 1.501(r)-4 through 1.501(r)-6), as a tax-exempt hospital facility, ${hospitalName} must evaluate timely financial assistance applications (federal minimum 240 days from first post-discharge statement; recorded policy window: ${windowTxt} days), halt any extraordinary collection actions while under review, and cap charges to FAP-eligible patients at Amounts Generally Billed (AGB) per 26 CFR 1.501(r)-5.`
      );
    } else if (policy?.fap_url) {
      lines.push(
        `Pursuant to ${hospitalName}'s Financial Assistance Policy${policy.agb_cap_applies ? ' (including its Amounts Generally Billed cap)' : ''}, please send a Financial Assistance Application and evaluate my account for relief.`
      );
    }
    if (charityResult) {
      lines.push(
        `Preliminary Household Screening Summary (${charityResult.fpl.year} HHS FPL): Household size ${charityResult.fpl.householdSize} in ${charityResult.fpl.state}, gross annual income ${fmtUsdExact(charityResult.fpl.annualIncome)} = ${charityResult.fpl.fplPct}% of HHS FPL (${fmtUsdExact(charityResult.fpl.fplDollars)} threshold). Assessment: ${charityResult.headline}.`
      );
    }
    if (policy?.fap_url) {
      lines.push(`Official Financial Assistance Page: ${policy.fap_url}`);
    }
  }

  // Section 3: No Surprises Act
  if (nsaResult?.protected) {
    lines.push('');
    lines.push('3. FEDERAL NO SURPRISES ACT BALANCE-BILLING NOTICE (42 U.S.C. § 300gg-111 / § 300gg-136)');
    lines.push(
      'Based on the care circumstances noted below, federal balance-billing and/or Good Faith Estimate protections appear to apply:'
    );
    for (const t of nsaResult.triggers) {
      lines.push(`- ${t.title} (${t.citation}): ${t.summary}`);
    }
    lines.push(
      `If out-of-network balance billing or a >= $400 Good Faith Estimate variance is involved, I reserve my right to escalate via CMS No Surprises Help Desk (${nsaResult.complaintUrl}).`
    );
  }

  // Verified reference appendix
  lines.push('');
  lines.push('VERIFIED PUBLIC RECORD REFERENCES:');
  lines.push(`- Hospital CMS MRF URL: ${mrfUrl}`);
  if (policy?.fap_url) lines.push(`- Hospital FAP Page URL: ${policy.fap_url}`);
  if (policy?.source_url) {
    lines.push(
      `- Verified Policy Document URL: ${policy.source_url}` +
        (policy?.source_sha256 ? ` (SHA-256: ${policy.source_sha256})` : '')
    );
  }
  lines.push('');
  lines.push('Please confirm receipt in writing and pause any collection activity during your review.');
  lines.push('');
  lines.push('Sincerely,');
  lines.push(patientName);
  lines.push('');
  lines.push(`[Generated locally via US Hospital Price Atlas Bill-Fighter — ${BILL_FIGHTER_DISCLAIMER}]`);

  return lines.join('\n');
}
