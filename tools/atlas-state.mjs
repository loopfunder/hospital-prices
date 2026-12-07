/**
 * Pure URL state parser, serializer, and alphabetical hospital filter for the
 * US Hospital Price Atlas. Zero DOM dependencies so it can be unit-tested
 * directly and inlined into standalone index.html.
 */

export const VALID_ATLAS_VIEWS = Object.freeze(['single', 'compare', 'coverage', 'bill-fighter']);
export const DEFAULT_CPT_CODE = '70551';
export const KNOWN_ATLAS_PARAMS = Object.freeze([
  'view',
  'tab',
  'cpt',
  'procedure',
  'code',
  'hospital',
  'hospitals',
  'city',
  'metro'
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
  const metroByLower = new Map();
  for (const h of sortedHospitals) {
    const c = typeof h?.city === 'string' ? h.city.trim() : '';
    if (c && !cityByLower.has(c.toLowerCase())) {
      cityByLower.set(c.toLowerCase(), c);
    }
    const m = typeof h?.metro === 'string' ? h.metro.trim() : '';
    if (m && !metroByLower.has(m.toLowerCase())) {
      metroByLower.set(m.toLowerCase(), m);
    }
  }

  const procedures = Array.isArray(data?.procedures) ? data.procedures : [];
  const procSet = new Set(procedures.map((p) => p.code));
  const defaultCpt = procSet.has(DEFAULT_CPT_CODE) ? DEFAULT_CPT_CODE : (procedures[0]?.code || DEFAULT_CPT_CODE);
  const defaultHospital = sortedHospitals[0]?.hospital_id || '';

  const params = extractQueryParams(search, hash);
  let hadUnknownParams = false;
  // Counts of what a link asked for that is not in the published data. Only
  // counts are kept, never the raw values, so a message can never echo them.
  const ignored = { hospitals: 0, cpt: false, hospital: false, other: 0 };
  for (const key of new Set(params.keys())) {
    if (!KNOWN_PARAM_SET.has(key)) {
      hadUnknownParams = true;
      ignored.other += 1;
    }
  }

  // Metro (canonical casing)
  let metro = '';
  if (params.has('metro')) {
    const rawMetro = (params.get('metro') || '').trim();
    if (rawMetro) {
      const matched = metroByLower.get(rawMetro.toLowerCase());
      if (matched) {
        metro = matched;
      } else {
        hadUnknownParams = true;
      }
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
        ignored.hospitals += 1;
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
      view = selectedHospitals.length > 0 || city || metro ? 'compare' : 'single';
    }
  } else {
    view = selectedHospitals.length > 0 || city || metro ? 'compare' : 'single';
  }

  // CPT procedure code
  const rawCpt = (params.get('cpt') ?? params.get('procedure') ?? params.get('code') ?? '').trim();
  let cpt = defaultCpt;
  if (rawCpt) {
    if (procSet.has(rawCpt)) {
      cpt = rawCpt;
    } else {
      hadUnknownParams = true;
      ignored.cpt = true;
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
      ignored.hospital = true;
    }
  }

  return {
    view,
    cpt,
    hospital,
    hospitals: selectedHospitals,
    city,
    metro,
    hadUnknownParams,
    ignored
  };
}

/**
 * Build the query string for a view. Only published ids are ever written:
 * the view name, a CPT code and hospital ids. A city or metro filter is
 * written as the ids of the hospitals it shows (needs `data`); the city or
 * metro itself, and anything a visitor typed, never goes into a link.
 */
export function serializeAtlasState(state, defaults = {}, data = null) {
  const view = VALID_ATLAS_VIEWS.includes(state?.view) ? state.view : 'single';
  const cpt = typeof state?.cpt === 'string' && state.cpt.trim() ? state.cpt.trim() : '';
  const hospital = typeof state?.hospital === 'string' && state.hospital.trim() ? state.hospital.trim() : '';
  const city = typeof state?.city === 'string' && state.city.trim() ? state.city.trim() : '';
  const metro = typeof state?.metro === 'string' && state.metro.trim() ? state.metro.trim() : '';
  let hospitals = Array.isArray(state?.hospitals)
    ? [...new Set(state.hospitals.map((s) => String(s || '').trim()).filter(Boolean))]
    : [];
  if (data && Array.isArray(data.hospitals)) {
    const known = new Set(data.hospitals.map((h) => h.hospital_id));
    if (city || metro || hospitals.length > 0) {
      hospitals = filterCompareHospitals(data.hospitals, { city, metro, selectedIds: hospitals })
        .map((h) => h.hospital_id)
        .filter((id) => known.has(id));
    }
  }

  const defaultView = defaults?.view || 'single';
  const defaultCpt = defaults?.cpt || DEFAULT_CPT_CODE;
  const defaultHospital = defaults?.hospital || '';

  if (
    defaults?.omitDefaults &&
    view === defaultView &&
    (!cpt || cpt === defaultCpt) &&
    (!hospital || hospital === defaultHospital) &&
    !city &&
    !metro &&
    hospitals.length === 0
  ) {
    return '';
  }

  const params = new URLSearchParams();
  params.set('view', view);

  if (view === 'single' || view === 'bill-fighter') {
    if (hospital) params.set('hospital', hospital);
    if (cpt) params.set('cpt', cpt);
  } else if (view === 'compare') {
    if (cpt) params.set('cpt', cpt);
    if (hospitals.length > 0) params.set('hospitals', hospitals.join(','));
  }

  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function filterCompareHospitals(hospitals, { city = '', metro = '', selectedIds = [] } = {}) {
  const sorted = sortHospitalsAlpha(hospitals);
  const cleanCity = typeof city === 'string' ? city.trim().toLowerCase() : '';
  const cleanMetro = typeof metro === 'string' ? metro.trim().toLowerCase() : '';
  const idSet = new Set(
    (Array.isArray(selectedIds) ? selectedIds : []).map((s) => String(s || '').trim()).filter(Boolean)
  );

  return sorted.filter((h) => {
    if (cleanMetro && String(h?.metro || '').trim().toLowerCase() !== cleanMetro) {
      return false;
    }
    if (cleanCity && String(h?.city || '').trim().toLowerCase() !== cleanCity) {
      return false;
    }
    if (idSet.size > 0 && !idSet.has(h?.hospital_id)) {
      return false;
    }
    return true;
  });
}

export const ATLAS_SITE_NAME = 'US Hospital Price Atlas';
export const ATLAS_HOME_TITLE = 'US Hospital Price Atlas — Compare Real Published Hospital Prices';

function joinNames(names) {
  if (names.length <= 1) return names.join('');
  if (names.length === 2) return names[0] + ' and ' + names[1];
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

/**
 * Plain title and visible heading for the current view, built only from
 * published names (procedure label, CPT code, hospital names).
 */
export function describeAtlasState(state, data, { isDefault = false } = {}) {
  const home = { heading: ATLAS_SITE_NAME, title: ATLAS_HOME_TITLE };
  if (isDefault) return home;
  const procedures = Array.isArray(data?.procedures) ? data.procedures : [];
  const allHospitals = Array.isArray(data?.hospitals) ? data.hospitals : [];
  const proc = procedures.find((p) => p.code === state?.cpt);
  const make = (heading) => ({ heading, title: heading + ' · ' + ATLAS_SITE_NAME });

  if (state?.view === 'coverage') return make('US metro coverage and open hospital slots');
  if (state?.view === 'bill-fighter') {
    const bfHosp = allHospitals.find((x) => x.hospital_id === state?.hospital);
    return make('Free Bill Fighter & 501(r) Charity Care' + (bfHosp ? ' · ' + bfHosp.hospital_name : ''));
  }
  if (!proc) return home;
  const procText = proc.label + ' (CPT ' + proc.code + ')';

  if (state?.view === 'compare') {
    const shown = filterCompareHospitals(allHospitals, {
      city: state.city,
      metro: state.metro,
      selectedIds: state.hospitals
    });
    const filtered = Boolean(state.city) || Boolean(state.metro) || (Array.isArray(state.hospitals) && state.hospitals.length > 0);
    if (shown.length === 0) return make(procText + ': no hospitals selected');
    if (!filtered) return make(procText + ': published prices at all ' + shown.length + ' hospitals');
    if (shown.length <= 3) return make(procText + ': published prices at ' + joinNames(shown.map((h) => h.hospital_name)));
    return make(procText + ': published prices at ' + shown.length + ' selected hospitals');
  }

  const h = allHospitals.find((x) => x.hospital_id === state?.hospital);
  if (!h) return home;
  return make(procText + ': published prices at ' + h.hospital_name);
}
