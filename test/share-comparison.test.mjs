import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

import {
  describeAtlasState,
  parseAtlasState,
  serializeAtlasState
} from '../tools/atlas-state.mjs';
import { createMockDom } from './helpers/mock-dom.mjs';

const SAMPLE_DATA = {
  procedures: [
    { code: '70551', label: 'Brain MRI without Contrast', category: 'Imaging', description: 'Brain MRI.' },
    { code: '99284', label: 'Emergency Department Visit, Level 4', category: 'Emergency', description: 'ER visit.' }
  ],
  hospitals: [
    { hospital_id: 'zeta-houston', hospital_name: 'Zeta Medical Center', city: 'Houston' },
    { hospital_id: 'alpha-austin', hospital_name: 'Alpha Hospital Austin', city: 'Austin' },
    { hospital_id: 'beta-houston', hospital_name: 'Beta Clinic Houston', city: 'Houston' },
    { hospital_id: 'gamma-austin', hospital_name: 'Gamma Hospital', city: 'Austin' },
    { hospital_id: 'delta-waco', hospital_name: 'Delta Hospital Waco', city: 'Waco' }
  ]
};

// ---------- C1: only published ids go into a link ----------

test('share link for a comparison carries only the procedure code and hospital ids', () => {
  const qs = serializeAtlasState(
    {
      view: 'compare',
      cpt: '99284',
      hospital: 'alpha-austin',
      hospitals: ['zeta-houston', 'beta-houston'],
      city: '',
      search: 'knee pain',
      postcode: '78701'
    },
    {},
    SAMPLE_DATA
  );
  const params = new URLSearchParams(qs);
  assert.deepEqual([...params.keys()].sort(), ['cpt', 'hospitals', 'view']);
  assert.equal(params.get('cpt'), '99284');
  assert.equal(params.get('hospitals'), 'beta-houston,zeta-houston');
  assert.doesNotMatch(qs, /knee|78701|postcode|search/);
});

test('a city filter is written into the link as the published hospital ids it shows, never as the city', () => {
  const qs = serializeAtlasState(
    { view: 'compare', cpt: '70551', hospitals: [], city: 'Houston' },
    {},
    SAMPLE_DATA
  );
  const params = new URLSearchParams(qs);
  assert.equal(params.has('city'), false);
  assert.equal(params.get('hospitals'), 'beta-houston,zeta-houston');

  // City plus a selection: the intersection, still only ids.
  const both = new URLSearchParams(
    serializeAtlasState(
      { view: 'compare', cpt: '70551', hospitals: ['alpha-austin', 'zeta-houston'], city: 'Houston' },
      {},
      SAMPLE_DATA
    )
  );
  assert.equal(both.has('city'), false);
  assert.equal(both.get('hospitals'), 'zeta-houston');

  // Reopening the link shows the same hospitals.
  const reopened = parseAtlasState(qs, '', SAMPLE_DATA);
  assert.equal(reopened.view, 'compare');
  assert.deepEqual(reopened.hospitals, ['beta-houston', 'zeta-houston']);
});

test('ids in a link that are not in the published data are ignored and counted', () => {
  const parsed = parseAtlasState(
    '?view=compare&cpt=99999&hospitals=alpha-austin,not-a-hospital,<img src=x>',
    '',
    SAMPLE_DATA
  );
  assert.deepEqual(parsed.hospitals, ['alpha-austin']);
  assert.equal(parsed.ignored.hospitals, 2);
  assert.equal(parsed.ignored.cpt, true);
  assert.equal(parsed.ignored.hospital, false);

  const clean = parseAtlasState('?view=compare&cpt=70551&hospitals=alpha-austin', '', SAMPLE_DATA);
  assert.deepEqual(clean.ignored, { hospitals: 0, cpt: false, hospital: false, other: 0 });

  const other = parseAtlasState('?view=compare&q=knee&postcode=78701', '', SAMPLE_DATA);
  assert.equal(other.ignored.other, 2);
});

// ---------- C2: title and heading describe the comparison ----------

test('describeAtlasState names the procedure and the hospitals of a comparison', () => {
  const few = describeAtlasState(
    { view: 'compare', cpt: '99284', hospitals: ['zeta-houston', 'alpha-austin'], city: '' },
    SAMPLE_DATA
  );
  assert.equal(
    few.heading,
    'Emergency Department Visit, Level 4 (CPT 99284): published prices at Alpha Hospital Austin and Zeta Medical Center'
  );
  assert.equal(few.title, few.heading + ' · Texas Hospital Price Atlas');

  const many = describeAtlasState(
    { view: 'compare', cpt: '70551', hospitals: ['alpha-austin', 'beta-houston', 'delta-waco', 'zeta-houston'], city: '' },
    SAMPLE_DATA
  );
  assert.equal(many.heading, 'Brain MRI without Contrast (CPT 70551): published prices at 4 selected hospitals');

  const city = describeAtlasState({ view: 'compare', cpt: '70551', hospitals: [], city: 'Houston' }, SAMPLE_DATA);
  assert.equal(city.heading, 'Brain MRI without Contrast (CPT 70551): published prices at Beta Clinic Houston and Zeta Medical Center');

  const all = describeAtlasState({ view: 'compare', cpt: '70551', hospitals: [], city: '' }, SAMPLE_DATA);
  assert.equal(all.heading, 'Brain MRI without Contrast (CPT 70551): published prices at all 5 hospitals');

  const single = describeAtlasState({ view: 'single', cpt: '70551', hospital: 'delta-waco' }, SAMPLE_DATA);
  assert.equal(single.heading, 'Brain MRI without Contrast (CPT 70551): published prices at Delta Hospital Waco');

  const home = describeAtlasState({ view: 'single', cpt: '70551', hospital: 'alpha-austin' }, SAMPLE_DATA, { isDefault: true });
  assert.equal(home.heading, 'Texas Hospital Price Atlas');
  assert.equal(home.title, 'Texas Hospital Price Atlas — Compare Real Published Hospital Prices');
});

// ---------- the generated page ----------

function loadPage() {
  const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
  const dataMatch = /<script id="atlas-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  const rawJson = dataMatch[1];
  const embedded = JSON.parse(rawJson.replace(/\\u003c/g, '<'));
  const scriptMatch = /<script id="atlas-data"[^>]*>[\s\S]*?<\/script>\s*<script>([\s\S]*?)<\/script>/.exec(html);
  return { html, rawJson, embedded, script: scriptMatch[1] };
}

function runPage(url, { share } = {}) {
  const page = loadPage();
  const dom = createMockDom(url);
  const dataNode = { id: 'atlas-data', textContent: page.rawJson };
  const orig = dom.documentObj.getElementById;
  dom.documentObj.getElementById = (id) => (id === 'atlas-data' ? dataNode : orig(id));
  const shareCalls = [];
  if (share) {
    dom.navigatorObj.share = async (payload) => {
      shareCalls.push(payload);
    };
  }
  const context = vm.createContext({
    window: dom.windowObj,
    document: dom.documentObj,
    navigator: dom.navigatorObj,
    URL,
    URLSearchParams,
    Map,
    Set
  });
  vm.runInContext(page.script, context);
  return { ...page, dom, shareCalls };
}

test('a shared comparison link reopens the comparison with a describing title and heading', () => {
  const { embedded } = loadPage();
  const ids = embedded.hospitals.slice(0, 2).map((h) => h.hospital_id);
  const { dom } = runPage(`https://loopfunder.github.io/hospital-prices/?view=compare&cpt=99284&hospitals=${ids.join(',')}`);
  const names = embedded.hospitals
    .filter((h) => ids.includes(h.hospital_id))
    .map((h) => h.hospital_name)
    .sort((a, b) => a.localeCompare(b, 'en'));
  const expected = `Emergency Department Visit, Level 4 (CPT 99284): published prices at ${names[0]} and ${names[1]}`;
  assert.equal(dom.elements.get('page-heading').textContent, expected);
  assert.equal(dom.documentObj.title, expected + ' · Texas Hospital Price Atlas');
  assert.equal(dom.elements.get('link-notice').classList.contains('hidden'), true);
});

test('unknown ids in a link are left out with a plain message that does not repeat them', () => {
  const { embedded } = loadPage();
  const id = embedded.hospitals[0].hospital_id;
  const { dom } = runPage(
    `https://loopfunder.github.io/hospital-prices/?view=compare&cpt=99284&hospitals=${id},call-555-0100,fake-er`
  );
  const notice = dom.elements.get('link-notice');
  assert.equal(notice.classList.contains('hidden'), false);
  assert.equal(
    notice.textContent,
    '2 hospitals in this link are not in the published data and were left out.'
  );
  assert.doesNotMatch(notice.textContent, /555|fake/);
  assert.ok(dom.historyCalls.some((c) => c.method === 'replaceState' && !c.url.includes('fake-er')));

  const bad = runPage('https://loopfunder.github.io/hospital-prices/?view=compare&cpt=12345');
  assert.equal(
    bad.dom.elements.get('link-notice').textContent,
    'The procedure code in this link is not in the published data. Showing CPT 70551 instead.'
  );
});

test('copy button names the comparison and copies a link with only published ids', async () => {
  const { embedded } = loadPage();
  const houston = embedded.hospitals.filter((h) => h.city === 'Houston').map((h) => h.hospital_id).sort();
  const { dom } = runPage('https://loopfunder.github.io/hospital-prices/?view=compare&cpt=70551&city=Houston');
  const btn = dom.elements.get('copy-share-link');
  assert.equal(btn.textContent, 'Copy link to this comparison');
  await btn.dispatchEvent('click');
  assert.equal(dom.clipboardWrites.length, 1);
  const url = new URL(dom.clipboardWrites[0]);
  assert.deepEqual([...url.searchParams.keys()].sort(), ['cpt', 'hospitals', 'view']);
  assert.deepEqual(url.searchParams.get('hospitals').split(',').sort(), houston);
  assert.equal(dom.elements.get('share-status').textContent, 'Link copied.');
});

test('the device share sheet is offered only when the browser has one', async () => {
  const without = runPage('https://loopfunder.github.io/hospital-prices/?view=compare&cpt=70551');
  assert.equal(without.dom.elements.get('share-native').classList.contains('hidden'), true);

  const { embedded } = loadPage();
  const id = embedded.hospitals[0].hospital_id;
  const withShare = runPage(`https://loopfunder.github.io/hospital-prices/?view=compare&cpt=70551&hospitals=${id}`, {
    share: true
  });
  const btn = withShare.dom.elements.get('share-native');
  assert.equal(btn.classList.contains('hidden'), false);
  await btn.dispatchEvent('click');
  assert.equal(withShare.shareCalls.length, 1);
  const payload = withShare.shareCalls[0];
  assert.equal(payload.title, withShare.dom.documentObj.title);
  const url = new URL(payload.url);
  assert.deepEqual([...url.searchParams.keys()].sort(), ['cpt', 'hospitals', 'view']);
  assert.equal(url.searchParams.get('hospitals'), id);
});

// ---------- C3: every number keeps its source and date ----------

test('every embedded hospital record carries a record date', () => {
  const { embedded } = loadPage();
  for (const h of embedded.hospitals) {
    assert.match(h.record_date, /^\d{4}-\d{2}-\d{2}$/, `${h.hospital_id} needs record_date`);
  }
});

test('each compared row and each single-view figure shows its source and date', () => {
  const { embedded } = loadPage();
  const h = embedded.hospitals[0];
  const { dom } = runPage(
    `https://loopfunder.github.io/hospital-prices/?view=compare&cpt=70551&hospitals=${h.hospital_id}`
  );
  const row = dom.elements.get('compare-tbody').innerHTML;
  assert.ok(row.includes(h.source_url.replace(/&/g, '&amp;')), 'row links the hospital file');
  assert.ok(row.includes('Record dated ' + h.record_date), 'row shows the record date');

  const single = runPage(
    `https://loopfunder.github.io/hospital-prices/?view=single&cpt=70551&hospital=${h.hospital_id}`
  );
  const metrics = single.dom.elements.get('single-metrics').innerHTML;
  const cards = metrics.split('<div class="metric">').slice(1);
  assert.equal(cards.length, 5);
  for (const card of cards) {
    assert.ok(card.includes('Record dated ' + h.record_date), 'each figure shows the record date');
    assert.ok(card.includes('hospital price file'), 'each figure names its source');
  }
});

test('comparison view renders horizontal price chart bars, spread badge, and OG card link', () => {
  const { embedded, html } = loadPage();
  assert.match(html, /id="save-compare-chart"[^>]*>Save comparison chart PNG<\/button>/);
  const ids = embedded.hospitals.slice(0, 3).map((h) => h.hospital_id);
  const { dom } = runPage(
    `https://loopfunder.github.io/hospital-prices/?view=compare&cpt=70551&hospitals=${ids.join(',')}`
  );
  const barsHtml = dom.elements.get('compare-chart-bars').innerHTML;
  assert.match(barsHtml, /chart-row/);
  assert.match(barsHtml, /chart-fill/);
  const ogHref = dom.elements.get('open-compare-card-link').getAttribute('href');
  assert.ok(ogHref.startsWith('https://loopfunder.com/help-build/hospital-prices/compare?'));
  assert.ok(ogHref.includes('code=70551'));
});
