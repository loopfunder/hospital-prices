/**
 * Registry of Austin, TX Hospital Price Atlas format & provenance adapters.
 *
 * Each adapter handles a documented hospital deviation from the bare
 * same-domain CMS v3.0.0 standard template while preserving exact raw-byte
 * SHA-256 hashing and deterministic canonical output.
 */

import * as bswHealth from './bsw-health.mjs';
import * as encompassHealth from './encompass-health.mjs';
import * as hcaLocalFile from './hca-local-file.mjs';
import * as westlakeMedicalCenter from './westlake-medical-center.mjs';

export const ADAPTERS = Object.freeze({
  'bsw-health': bswHealth,
  'encompass-health': encompassHealth,
  'hca-local-file': hcaLocalFile,
  'westlake-medical-center': westlakeMedicalCenter
});

export function getAdapter(adapterName) {
  if (!adapterName) return null;
  const adapter = Object.hasOwn(ADAPTERS, adapterName) ? ADAPTERS[adapterName] : null;
  if (!adapter) {
    throw new Error(
      `Unknown adapter "${adapterName}". Available adapters: ${Object.keys(ADAPTERS).join(', ')}`
    );
  }
  return adapter;
}

export function listAdapters() {
  return Object.values(ADAPTERS).map((a) => ({
    name: a.name,
    description: a.description,
    localFileOnly: Boolean(a.localFileOnly)
  }));
}
