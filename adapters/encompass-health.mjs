import { publicFetch, boundedText } from '../tools/public-fetch.mjs';
/**
 * Adapter: Encompass Health Rehabilitation Hospital of Austin (encompass-health)
 *
 * Encompass Health publishes a compliant CMS v3.0.0 Tall CSV with two
 * adapter-handled properties:
 *   1. Host provenance: https://www.encompasshealth.com/cms-hpt.txt declares
 *      `mrf-url` on Encompass Health's Sitecore CDN (`edge.sitecorecloud.io`).
 *      This adapter verifies live against `cms-hpt.txt` on the hospital's own
 *      registered domain that the exact CDN URL is declared there.
 *   2. Code typing & rehab scope: Encompass Health labels its 5-digit CPT
 *      procedures in `code|1` with `code|1|type = CDM`. This adapter accepts
 *      exact 5-digit canonical CPT matches with type CPT, HCPCS, or CDM while
 *      leaving acute-care CPT codes absent from an inpatient rehabilitation
 *      chargemaster as `null` (never fabricated).
 */

export const name = 'encompass-health';

export const description =
  'Verifies cms-hpt.txt CDN host provenance on www.encompasshealth.com -> edge.sitecorecloud.io and extracts CDM-typed 5-digit CPT rows without fabricating omitted acute-care codes.';

const USER_AGENT = 'Loopfunder-HospitalPriceAtlas/0.1 (+https://loopfunder.com)';

/**
 * Parse a CMS 45 CFR 180.50(d)(6) `cms-hpt.txt` file into an array of blocks.
 */
export function parseCmsHptTxt(text) {
  const blocks = [];
  let cur = Object.create(null);
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      if (Object.keys(cur).length > 0) {
        blocks.push(cur);
        cur = Object.create(null);
      }
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (key === 'location-name' && Object.keys(cur).length > 0) {
      blocks.push(cur);
      cur = Object.create(null);
    }
    cur[key] = val;
  }
  if (Object.keys(cur).length > 0) blocks.push(cur);
  return blocks;
}

/**
 * Verify that `slot.cms_hpt_url` on `slot.registered_domain` explicitly declares
 * `mrf-url` matching `slot.mrf_url`.
 */
export async function verifySourceUrl(slot, { fetchImpl = null } = {}) {
  if (!slot?.cms_hpt_url || !slot?.registered_domain || !slot?.mrf_url) {
    throw new Error('encompass-health adapter requires slot.cms_hpt_url, slot.registered_domain, and slot.mrf_url');
  }

  const hptUrl = new URL(slot.cms_hpt_url);
  if (hptUrl.protocol !== 'https:' || hptUrl.hostname.toLowerCase() !== slot.registered_domain.toLowerCase()) {
    throw new Error(
      `cms_hpt_url "${slot.cms_hpt_url}" must use HTTPS on registered_domain "${slot.registered_domain}"`
    );
  }

  const res = await publicFetch(slot.cms_hpt_url, {
    fetchImpl, allowedHost: slot.registered_domain,
    headers: { 'User-Agent': USER_AGENT },
    timeoutMs: 30000
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${slot.cms_hpt_url}`);
  }
  const text = await boundedText(res);
  const blocks = parseCmsHptTxt(text);
  const match = blocks.find((b) => b['mrf-url'] === slot.mrf_url);
  if (!match) {
    throw new Error(
      `CDN provenance check failed: ${slot.cms_hpt_url} does not declare mrf-url "${slot.mrf_url}"`
    );
  }

  const mrfParsed = new URL(slot.mrf_url);
  if (mrfParsed.protocol !== 'https:') {
    throw new Error(`Declared mrf-url must use HTTPS: ${slot.mrf_url}`);
  }

  return {
    mrfUrl: slot.mrf_url,
    verifiedVia: slot.cms_hpt_url,
    locationName: match['location-name'] || null
  };
}

export function createExtractorOptions() {
  return {
    acceptedCodeTypes: ['CPT', 'HCPCS', 'CDM']
  };
}
