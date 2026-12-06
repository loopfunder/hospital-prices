/**
 * Pure URL state parser, serializer, and alphabetical hospital filter for the
 * Texas Hospital Price Atlas. Zero DOM dependencies so it can be unit-tested
 * directly and inlined into standalone index.html.
 */

export const VALID_ATLAS_VIEWS = Object.freeze(['single', 'compare', 'coverage']);
export const DEFAULT_CPT_CODE = '70551';
export const KNOWN_ATLAS_PARAMS = Object.freeze([
  'view',
  'tab',
  'cpt',
  'procedure',
  'code',
  'hospital',
  'hospitals',
  'city'
]);

const KNOWN_PARAM_SET = new Set(KNOWN_ATLAS_PARAMS);

function sortHospitalsAlpha(hospitals) {
  return [...(Array.isArray(hospitals) ? hospitals : [])].sort((a, b) => {
    const byName = String(a?.hospital_name || '').localeCompare(String(b?.hospital_name || ''), 'en');
    if (byName !== 0) return byName;
    return String(a?.hospital_id || '').localeCompare(String(b?.hospital_id || ''), 'en');
  });
}

function extractQueryParams(search, hash) {
  const searchStr = typeof search === 'string' ? search.replace(/^\?/, '') : '';
  const searchParams = new URLSearchParams(searchStr);
  const hasKnownSearch = KNOWN_ATLAS_PARAMS.some((k) => searchParams.has(k));
  if (hasKnownSearch) {
    return searchParams;
  }

  const hashStr = typeof hash === 'string' ? hash.replace(/^#/, '').replace(/^\?/, '') : '';
  if (hashStr && hashStr.includes('=')) {
    const hashParams = new URLSearchParams(hashStr);
    const hasKnownHash = KNOWN_ATLAS_PARAMS.some((k) => hashParams.has(k));
    if (hasKnownHash) {
      return hashParams;
    }
  }
  return searchParams;
}

export function parseAtlasState(search, hash, data) {
  const sortedHospitals = sortHospitalsAlpha(data?.hospitals);
  const hospitalById = new Map(sortedHospitals.map((h) => [h.hospital_id, h]));
  const cityByLower = new Map();
  for (const h of sortedHospitals) {
    const c = typeof h?.city === 'string' ? h.city.trim() : '';
    if (c && !cityByLower.has(c.toLowerCase())) {
      cityByLower.set(c.toLowerCase(), c);
    }
  }

  const procedures = Array.isArray(data?.procedures) ? data.procedures : [];
  const procSet = new Set(procedures.map((p) => p.code));
  const defaultCpt = procSet.has(DEFAULT_CPT_CODE) ? DEFAULT_CPT_CODE : (procedures[0]?.code || DEFAULT_CPT_CODE);
  const defaultHospital = sortedHospitals[0]?.hospital_id || '';

  const params = extractQueryParams(search, hash);
  let hadUnknownParams = false;
  for (const key of params.keys()) {
    if (!KNOWN_PARAM_SET.has(key)) {
      hadUnknownParams = true;
    }
  }

  // City (canonical casing)
  let city = '';
  if (params.has('city')) {
    const rawCity = (params.get('city') || '').trim();
    if (rawCity) {
      const matched = cityByLower.get(rawCity.toLowerCase());
      if (matched) {
        city = matched;
      } else {
        hadUnknownParams = true;
      }
    }
  }

  // Multi-hospital selection (deduplicated, sorted alphabetically by hospital_name)
  let selectedHospitals = [];
  if (params.has('hospitals')) {
    const rawList = (params.get('hospitals') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const validIds = new Set();
    for (const id of rawList) {
      if (hospitalById.has(id)) {
        validIds.add(id);
      } else {
        hadUnknownParams = true;
      }
    }
    selectedHospitals = sortHospitalsAlpha([...validIds].map((id) => hospitalById.get(id))).map(
      (h) => h.hospital_id
    );
  }

  // View / tab
  const rawView = (params.get('view') ?? params.get('tab') ?? '').trim().toLowerCase();
  let view;
  if (rawView) {
    if (VALID_ATLAS_VIEWS.includes(rawView)) {
      view = rawView;
    } else {
      hadUnknownParams = true;
      view = selectedHospitals.length > 0 || city ? 'compare' : 'single';
    }
  } else {
    view = selectedHospitals.length > 0 || city ? 'compare' : 'single';
  }

  // CPT procedure code
  const rawCpt = (params.get('cpt') ?? params.get('procedure') ?? params.get('code') ?? '').trim();
  let cpt = defaultCpt;
  if (rawCpt) {
    if (procSet.has(rawCpt)) {
      cpt = rawCpt;
    } else {
      hadUnknownParams = true;
    }
  }

  // Single hospital ID
  const rawHospital = (params.get('hospital') || '').trim();
  let hospital = defaultHospital;
  if (rawHospital) {
    if (hospitalById.has(rawHospital)) {
      hospital = rawHospital;
    } else {
      hadUnknownParams = true;
    }
  }

  return {
    view,
    cpt,
    hospital,
    hospitals: selectedHospitals,
    city,
    hadUnknownParams
  };
}

export function serializeAtlasState(state, defaults = {}) {
  const view = VALID_ATLAS_VIEWS.includes(state?.view) ? state.view : 'single';
  const cpt = typeof state?.cpt === 'string' && state.cpt.trim() ? state.cpt.trim() : '';
  const hospital = typeof state?.hospital === 'string' && state.hospital.trim() ? state.hospital.trim() : '';
  const city = typeof state?.city === 'string' && state.city.trim() ? state.city.trim() : '';
  const hospitals = Array.isArray(state?.hospitals)
    ? [...new Set(state.hospitals.map((s) => String(s || '').trim()).filter(Boolean))]
    : [];

  const defaultView = defaults?.view || 'single';
  const defaultCpt = defaults?.cpt || DEFAULT_CPT_CODE;
  const defaultHospital = defaults?.hospital || '';

  if (
    defaults?.omitDefaults &&
    view === defaultView &&
    (!cpt || cpt === defaultCpt) &&
    (!hospital || hospital === defaultHospital) &&
    !city &&
    hospitals.length === 0
  ) {
    return '';
  }

  const params = new URLSearchParams();
  params.set('view', view);

  if (view === 'single') {
    if (hospital) params.set('hospital', hospital);
    if (cpt) params.set('cpt', cpt);
  } else if (view === 'compare') {
    if (cpt) params.set('cpt', cpt);
    if (city) params.set('city', city);
    if (hospitals.length > 0) params.set('hospitals', hospitals.join(','));
  }

  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function filterCompareHospitals(hospitals, { city = '', selectedIds = [] } = {}) {
  const sorted = sortHospitalsAlpha(hospitals);
  const cleanCity = typeof city === 'string' ? city.trim().toLowerCase() : '';
  const idSet = new Set(
    (Array.isArray(selectedIds) ? selectedIds : []).map((s) => String(s || '').trim()).filter(Boolean)
  );

  return sorted.filter((h) => {
    if (cleanCity && String(h?.city || '').trim().toLowerCase() !== cleanCity) {
      return false;
    }
    if (idSet.size > 0 && !idSet.has(h?.hospital_id)) {
      return false;
    }
    return true;
  });
}
