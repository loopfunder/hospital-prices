import { publicFetch, boundedText } from '../tools/public-fetch.mjs';
/**
 * Adapter: Baylor Scott & White Health (bsw-health)
 *
 * Baylor Scott & White Health's `/cms-hpt.txt` currently rewrites through
 * Next.js to an HTML document without plain-text CMS `mrf-url` lines.
 * However, BSW Health publishes direct links to all facility CMS v3.0.0 CSV
 * files in plain server-rendered HTML on its official transparency page:
 *   https://www.bswhealth.com/patient-tools/registration-and-billing/estimate-your-cost-of-care
 *
 * Each link points to BSW's Azure CDN (`wadcdn.azureedge.net/bswhealth/com/siteassets/pricing-transparency/...`).
 * This adapter verifies live against the official page on `www.bswhealth.com`
 * that the exact `mrf_url` is published there before streaming the CMS v3.0.0 CSV.
 */

export const name = 'bsw-health';

export const description =
  'Verifies BSW Health Azure CDN MRF links directly from the official SSR pricing transparency page on www.bswhealth.com and streams the CMS v3.0.0 CSV.';

const USER_AGENT = 'Loopfunder-HospitalPriceAtlas/0.1 (+https://loopfunder.com)';

/**
 * Extract all official BSW Health `*_standardcharges.csv` HTTPS URLs from the
 * server-rendered HTML of `www.bswhealth.com/patient-tools/registration-and-billing/estimate-your-cost-of-care`.
 */
export function parseBswTransparencyLinks(html) {
  const re = /https:\/\/wadcdn\.azureedge\.net\/bswhealth\/com\/siteassets\/pricing-transparency\/[A-Za-z0-9._-]+_standardcharges\.(?:csv|json|zip)/gi;
  const matches = String(html || '').match(re) || [];
  return [...new Set(matches)].sort();
}

/**
 * Verify that `slot.source_page_url` on `slot.registered_domain` (`www.bswhealth.com`)
 * explicitly links to `slot.mrf_url`.
 */
export async function verifySourceUrl(slot, { fetchImpl = null } = {}) {
  if (!slot?.source_page_url || !slot?.registered_domain || !slot?.mrf_url) {
    throw new Error('bsw-health adapter requires slot.source_page_url, slot.registered_domain, and slot.mrf_url');
  }

  const pageUrl = new URL(slot.source_page_url);
  if (pageUrl.protocol !== 'https:' || pageUrl.hostname.toLowerCase() !== slot.registered_domain.toLowerCase()) {
    throw new Error(
      `source_page_url "${slot.source_page_url}" must use HTTPS on registered_domain "${slot.registered_domain}"`
    );
  }

  const res = await publicFetch(slot.source_page_url, {
    fetchImpl, allowedHost: slot.registered_domain,
    headers: { 'User-Agent': USER_AGENT },
    timeoutMs: 30000
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${slot.source_page_url}`);
  }
  const html = await boundedText(res);
  const links = parseBswTransparencyLinks(html);
  if (!links.includes(slot.mrf_url)) {
    throw new Error(
      `BSW transparency page provenance check failed: ${slot.source_page_url} does not link to "${slot.mrf_url}" (found ${links.length} standardcharges links)`
    );
  }

  return {
    mrfUrl: slot.mrf_url,
    verifiedVia: slot.source_page_url,
    discoveredCount: links.length
  };
}

export function createExtractorOptions() {
  return {};
}
