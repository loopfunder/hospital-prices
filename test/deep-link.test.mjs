import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

import {
  DEFAULT_CPT_CODE,
  filterCompareHospitals,
  parseAtlasState,
  serializeAtlasState
} from '../tools/atlas-state.mjs';

const SAMPLE_DATA = {
  procedures: [
    { code: '59409', label: 'Vaginal Delivery Only', category: 'Obstetrics', description: 'Vaginal delivery.' },
    { code: '70551', label: 'Brain MRI without Contrast', category: 'Imaging', description: 'Brain MRI.' },
    { code: '74177', label: 'CT Abdomen & Pelvis with Contrast', category: 'Imaging', description: 'CT scan.' },
    { code: '99284', label: 'Emergency Department Visit, Level 4', category: 'Emergency', description: 'ER visit.' }
  ],
  hospitals: [
    {
      hospital_id: 'zeta-houston',
      hospital_name: 'Zeta Medical Center',
      city: 'Houston'
    },
    {
      hospital_id: 'alpha-austin',
      hospital_name: 'Alpha Hospital Austin',
      city: 'Austin'
    },
    {
      hospital_id: 'beta-houston',
      hospital_name: 'Beta Clinic Houston',
      city: 'Houston'
    }
  ]
};

test('parseAtlasState resolves defaults, valid views, aliases, and alphabetical multi-hospital sorting', () => {
  const def = parseAtlasState('', '', SAMPLE_DATA);
  assert.deepEqual(def, {
    view: 'single',
    cpt: DEFAULT_CPT_CODE,
    hospital: 'alpha-austin',
    hospitals: [],
    city: '',
    hadUnknownParams: false
  });

  const single = parseAtlasState('?view=single&hospital=zeta-houston&cpt=99284', '', SAMPLE_DATA);
  assert.equal(single.view, 'single');
  assert.equal(single.hospital, 'zeta-houston');
  assert.equal(single.cpt, '99284');
  assert.equal(single.hadUnknownParams, false);

  // Unsorted + duplicate hospitals must deduplicate and sort alphabetically by hospital_name
  const cmp = parseAtlasState(
    '?view=compare&cpt=74177&hospitals=zeta-houston,alpha-austin,zeta-houston',
    '',
    SAMPLE_DATA
  );
  assert.equal(cmp.view, 'compare');
  assert.equal(cmp.cpt, '74177');
  assert.deepEqual(cmp.hospitals, ['alpha-austin', 'zeta-houston']);
  assert.equal(cmp.hadUnknownParams, false);

  // City filter alone implies compare view and normalizes casing
  const byCity = parseAtlasState('?city=houston', '', SAMPLE_DATA);
  assert.equal(byCity.view, 'compare');
  assert.equal(byCity.city, 'Houston');
  assert.equal(byCity.hadUnknownParams, false);

  // Aliases (tab, procedure, code)
  const aliased = parseAtlasState('?tab=coverage&procedure=59409', '', SAMPLE_DATA);
  assert.equal(aliased.view, 'coverage');
  assert.equal(aliased.cpt, '59409');
  assert.equal(aliased.hadUnknownParams, false);

  const codeAlias = parseAtlasState('?code=99284', '', SAMPLE_DATA);
  assert.equal(codeAlias.cpt, '99284');
});

test('parseAtlasState supports hash fallback and safely rejects invalid or XSS params', () => {
  const fromHash = parseAtlasState('', '#view=compare&cpt=99284&city=austin', SAMPLE_DATA);
  assert.equal(fromHash.view, 'compare');
  assert.equal(fromHash.cpt, '99284');
  assert.equal(fromHash.city, 'Austin');
  assert.equal(fromHash.hadUnknownParams, false);

  const fromHashQ = parseAtlasState('', '#?view=single&hospital=beta-houston&cpt=59409', SAMPLE_DATA);
  assert.equal(fromHashQ.view, 'single');
  assert.equal(fromHashQ.hospital, 'beta-houston');
  assert.equal(fromHashQ.cpt, '59409');

  // Search takes precedence over hash when known params exist in search
  const searchWins = parseAtlasState('?view=single&hospital=zeta-houston', '#view=coverage', SAMPLE_DATA);
  assert.equal(searchWins.view, 'single');
  assert.equal(searchWins.hospital, 'zeta-houston');

  // Invalid values + XSS payloads fall back cleanly without throwing
  const bad = parseAtlasState(
    '?view=<script>alert(1)</script>&cpt=99999&hospital=nope&hospitals=alpha-austin,<img src=x>&city="><svg>&extra=1',
    '',
    SAMPLE_DATA
  );
  assert.equal(bad.view, 'compare'); // valid hospital alpha-austin remained
  assert.equal(bad.cpt, DEFAULT_CPT_CODE);
  assert.equal(bad.hospital, 'alpha-austin');
  assert.deepEqual(bad.hospitals, ['alpha-austin']);
  assert.equal(bad.city, '');
  assert.equal(bad.hadUnknownParams, true);

  const allBad = parseAtlasState('?view=bogus&hospitals=invalid-id', '', SAMPLE_DATA);
  assert.equal(allBad.view, 'single');
  assert.deepEqual(allBad.hospitals, []);
  assert.equal(allBad.hadUnknownParams, true);
});

test('serializeAtlasState produces minimal canonical URLs and filterCompareHospitals preserves A-Z order', () => {
  assert.equal(
    serializeAtlasState(
      { view: 'single', cpt: '70551', hospital: 'alpha-austin', hospitals: [], city: '' },
      { view: 'single', cpt: '70551', hospital: 'alpha-austin', omitDefaults: true }
    ),
    ''
  );

  const qs = serializeAtlasState({
    view: 'compare',
    cpt: '99284',
    hospital: 'alpha-austin',
    hospitals: ['beta-houston', 'zeta-houston'],
    city: 'Houston'
  });
  assert.equal(qs, '?view=compare&cpt=99284&city=Houston&hospitals=beta-houston%2Czeta-houston');

  const parsedBack = parseAtlasState(qs, '', SAMPLE_DATA);
  assert.equal(parsedBack.view, 'compare');
  assert.equal(parsedBack.cpt, '99284');
  assert.equal(parsedBack.city, 'Houston');
  assert.deepEqual(parsedBack.hospitals, ['beta-houston', 'zeta-houston']);

  assert.equal(serializeAtlasState({ view: 'coverage', cpt: '70551', hospital: 'alpha-austin' }), '?view=coverage');

  // filterCompareHospitals always returns alphabetical order by hospital_name
  const houston = filterCompareHospitals(SAMPLE_DATA.hospitals, { city: 'houston' });
  assert.deepEqual(
    houston.map((h) => h.hospital_id),
    ['beta-houston', 'zeta-houston']
  );

  const subset = filterCompareHospitals(SAMPLE_DATA.hospitals, {
    city: 'Houston',
    selectedIds: ['zeta-houston', 'alpha-austin']
  });
  assert.deepEqual(
    subset.map((h) => h.hospital_id),
    ['zeta-houston']
  );
});

function createMockDom(initialUrl) {
  const elements = new Map();
  const urlObj = new URL(initialUrl);
  const historyCalls = [];
  const clipboardWrites = [];
  const windowListeners = new Map();

  function makeClassList(el) {
    const set = new Set();
    return {
      add(cls) { set.add(cls); },
      remove(cls) { set.delete(cls); },
      contains(cls) { return set.has(cls); },
      toggle(cls, force) {
        if (force === undefined) {
          if (set.has(cls)) { set.delete(cls); return false; }
          set.add(cls); return true;
        }
        if (force) set.add(cls);
        else set.delete(cls);
        return Boolean(force);
      }
    };
  }

  function makeElement(tag, id = '') {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      id,
      value: '',
      checked: false,
      type: '',
      className: '',
      textContent: '',
      _innerHTML: '',
      children,
      classList: null,
      set innerHTML(html) {
        el._innerHTML = String(html);
      },
      get innerHTML() {
        return el._innerHTML;
      },
      appendChild(child) {
        children.push(child);
        if (tag === 'select' && children.length === 1 && !el.value) {
          el.value = child.value;
        }
        return child;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      async dispatchEvent(type) {
        const results = [];
        for (const fn of listeners.get(type) || []) {
          results.push(await fn({ type, target: el }));
        }
        return results;
      },
      querySelectorAll(selector) {
        const found = [];
        function walk(node) {
          for (const c of node.children) {
            if (selector === 'input[type="checkbox"]' && c.tagName === 'INPUT' && c.type === 'checkbox') {
              found.push(c);
            }
            walk(c);
          }
        }
        walk(el);
        return found;
      }
    };
    el.classList = makeClassList(el);
    if (id) elements.set(id, el);
    return el;
  }

  // Register static DOM IDs from index.html
  for (const id of [
    'tab-single',
    'tab-compare',
    'tab-coverage',
    'view-single',
    'view-compare',
    'view-coverage',
    'hospital-select',
    'procedure-select',
    'compare-procedure-select',
    'compare-city-select',
    'compare-hospital-picker',
    'compare-clear-btn',
    'compare-filter-summary',
    'copy-share-link',
    'share-status',
    'single-proc-summary',
    'single-metrics',
    'single-provenance',
    'compare-proc-summary',
    'compare-tbody',
    'open-slots-callout',
    'coverage-tbody'
  ]) {
    const tag = id.includes('select') ? 'select' : id.includes('tbody') ? 'tbody' : 'div';
    const el = makeElement(tag, id);
    if (id === 'view-compare' || id === 'view-coverage') el.classList.add('hidden');
  }

  const locationObj = {
    get origin() { return urlObj.origin; },
    get pathname() { return urlObj.pathname; },
    get search() { return urlObj.search; },
    get hash() { return urlObj.hash; }
  };

  const historyObj = {
    pushState(_s, _t, next) {
      const updated = new URL(next, urlObj.origin);
      urlObj.pathname = updated.pathname;
      urlObj.search = updated.search;
      urlObj.hash = updated.hash;
      historyCalls.push({ method: 'pushState', url: next });
    },
    replaceState(_s, _t, next) {
      const updated = new URL(next, urlObj.origin);
      urlObj.pathname = updated.pathname;
      urlObj.search = updated.search;
      urlObj.hash = updated.hash;
      historyCalls.push({ method: 'replaceState', url: next });
    }
  };

  const windowObj = {
    location: locationObj,
    history: historyObj,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    triggerPopstate(nextUrl) {
      const updated = new URL(nextUrl, urlObj.origin);
      urlObj.pathname = updated.pathname;
      urlObj.search = updated.search;
      urlObj.hash = updated.hash;
      for (const fn of windowListeners.get('popstate') || []) {
        fn({ type: 'popstate' });
      }
    }
  };

  const documentObj = {
    getElementById(id) {
      return elements.get(id) || null;
    },
    createElement(tag) {
      return makeElement(tag);
    }
  };

  return {
    elements,
    historyCalls,
    clipboardWrites,
    windowObj,
    documentObj,
    navigatorObj: {
      clipboard: {
        async writeText(txt) {
          clipboardWrites.push(txt);
        }
      }
    }
  };
}

test('generated index.html restores deep-linked compare state, switches tabs, syncs URL, and escapes XSS safely', async () => {
  const htmlPath = path.resolve('index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const dataMatch = /<script id="atlas-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(dataMatch, 'index.html must embed atlas-data JSON');
  const rawJson = dataMatch[1].replace(/\\u003c/g, '<');
  const embedded = JSON.parse(rawJson);
  assert.ok(embedded.hospitals.length >= 26, `expected 26+ hospitals in index.html, got ${embedded.hospitals.length}`);

  const scriptMatch = /<script id="atlas-data"[^>]*>[\s\S]*?<\/script>\s*<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch, 'index.html must contain main inline script');

  const firstId = embedded.hospitals[0].hospital_id;
  const houstonHosp = embedded.hospitals.find((h) => h.city === 'Houston');
  const wacoHosp = embedded.hospitals.find((h) => h.city === 'Waco');
  assert.ok(houstonHosp && wacoHosp, 'index.html must include Houston and Waco Wave-3 hospitals');

  const initialUrl =
    `https://loopfunder.github.io/hospital-prices/?view=compare&cpt=99284&hospitals=${wacoHosp.hospital_id},${houstonHosp.hospital_id}&bogus=<script>alert(1)</script>`;
  const dom = createMockDom(initialUrl);
  dom.elements.get('atlas-data') || dom.documentObj.createElement('script');
  const dataNode = { id: 'atlas-data', textContent: rawJson };
  const origGetById = dom.documentObj.getElementById;
  dom.documentObj.getElementById = (id) => (id === 'atlas-data' ? dataNode : origGetById(id));

  const context = vm.createContext({
    window: dom.windowObj,
    document: dom.documentObj,
    navigator: dom.navigatorObj,
    URL,
    URLSearchParams,
    Map,
    Set
  });
  vm.runInContext(scriptMatch[1], context);

  // Compare tab must be active and Single tab hidden
  assert.equal(dom.elements.get('tab-compare').getAttribute('aria-selected'), 'true');
  assert.equal(dom.elements.get('tab-single').getAttribute('aria-selected'), 'false');
  assert.equal(dom.elements.get('view-compare').classList.contains('hidden'), false);
  assert.equal(dom.elements.get('view-single').classList.contains('hidden'), true);
  assert.equal(dom.elements.get('compare-procedure-select').value, '99284');

  // Unknown param triggered replaceState to canonical URL without <script>
  assert.ok(dom.historyCalls.some((c) => c.method === 'replaceState' && !c.url.includes('bogus')));
  assert.doesNotMatch(dom.elements.get('compare-tbody').innerHTML, /<script>/);

  // Only the 2 deep-linked hospitals should appear in #compare-tbody in alphabetical order
  const rowMatches = [...dom.elements.get('compare-tbody').innerHTML.matchAll(/data-hospital-id="([^"]+)"/g)].map(
    (m) => m[1]
  );
  const expectedOrder = [houstonHosp, wacoHosp]
    .sort((a, b) => a.hospital_name.localeCompare(b.hospital_name, 'en'))
    .map((h) => h.hospital_id);
  assert.deepEqual(rowMatches, expectedOrder);

  // #hospital-select must use hospital_id values, not numeric indices
  const hospOptions = dom.elements.get('hospital-select').children;
  assert.equal(hospOptions[0].value, firstId);

  // Switch to single tab and pick a hospital -> pushState + URL updates
  dom.elements.get('tab-single').dispatchEvent('click');
  assert.equal(dom.elements.get('view-single').classList.contains('hidden'), false);
  assert.equal(dom.historyCalls.at(-1).method, 'pushState');

  dom.elements.get('hospital-select').value = houstonHosp.hospital_id;
  dom.elements.get('hospital-select').dispatchEvent('change');
  assert.match(dom.elements.get('single-provenance').innerHTML, new RegExp(houstonHosp.city));
  assert.match(dom.windowObj.location.search, new RegExp(`hospital=${houstonHosp.hospital_id}`));

  // Copy share link writes to clipboard and updates aria-live status
  await dom.elements.get('copy-share-link').dispatchEvent('click');
  assert.equal(dom.clipboardWrites.length, 1);
  assert.match(dom.clipboardWrites[0], new RegExp(`hospital=${houstonHosp.hospital_id}`));
  assert.equal(dom.elements.get('share-status').textContent, 'Share link copied.');

  // Browser popstate restores compare view filtered by city
  dom.windowObj.triggerPopstate('https://loopfunder.github.io/hospital-prices/?view=compare&city=Austin&cpt=70551');
  assert.equal(dom.elements.get('tab-compare').getAttribute('aria-selected'), 'true');
  assert.equal(dom.elements.get('compare-city-select').value, 'Austin');
});

test('data/hospitals/index.json and data/index.json keep strict alphabetical hospital_name ordering', () => {
  for (const rel of ['data/hospitals/index.json', 'data/index.json']) {
    const idx = JSON.parse(fs.readFileSync(path.resolve(rel), 'utf8'));
    assert.ok(Array.isArray(idx.items) && idx.items.length >= 26, `${rel} must list 26+ hospitals`);
    for (let i = 1; i < idx.items.length; i++) {
      const prev = idx.items[i - 1].hospital_name;
      const cur = idx.items[i].hospital_name;
      assert.ok(
        prev.localeCompare(cur, 'en') <= 0,
        `${rel} out-of-order at index ${i}: "${prev}" should not follow "${cur}"`
      );
    }
  }
});
