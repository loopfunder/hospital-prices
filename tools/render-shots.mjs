#!/usr/bin/env node
/**
 * Renders plain-English showcase preview images directly from data/hospitals/*.json:
 * - shots/world.jpg (1600x1000 desktop hero)
 * - shots/world-mobile.jpg (800x1000 mobile hero)
 *
 * Uses headless Chrome (or Chromium) + macOS sips (or python3 PIL) to produce crisp JPEGs.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCharityCareMap } from './charity-care.mjs';

function charityBadgeText(charity) {
  if (!charity) return '501(r) policy verified';
  if (charity.free_care_fpl_pct !== null) {
    return `501(r): <=${charity.free_care_fpl_pct}% FPL free` +
      (charity.discount_fpl_pct && charity.discount_fpl_pct > charity.free_care_fpl_pct
        ? `, <=${charity.discount_fpl_pct}% discount`
        : '');
  }
  if (charity.discount_fpl_pct !== null) {
    return `Charity care: <=${charity.discount_fpl_pct}% FPL discount`;
  }
  return charity.fap_url ? 'Official FAP verified' : 'For-profit · CMS cash rate audit';
}

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'google-chrome',
  'chromium'
].filter(Boolean);

function findChrome() {
  for (const c of CHROME_CANDIDATES) {
    if (c.startsWith('/')) {
      if (fs.existsSync(c)) return c;
    } else {
      try {
        return execFileSync('which', [c], { encoding: 'utf8' }).trim();
      } catch {
        // continue
      }
    }
  }
  throw new Error('Could not find Chrome/Chromium binary. Set CHROME_PATH.');
}

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDollar(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return null;
  return '$' + Math.round(Number(v)).toLocaleString('en-US');
}

const HIGHLIGHT_PROCS = [
  { code: '70551', name: 'Brain MRI', detail: 'Without contrast · facility fee' },
  { code: '74177', name: 'CT Abdomen & Pelvis', detail: 'With contrast · facility fee' },
  { code: '99284', name: 'ER Visit (Level 4)', detail: 'Moderate severity · facility fee' },
  { code: '59409', name: 'Vaginal Delivery', detail: 'Hospital delivery · facility fee' }
];

function loadHospitals() {
  const itemsDir = path.resolve('desk/items');
  const dataDir = path.resolve('data/hospitals');
  const slots = new Map();
  for (const f of fs.readdirSync(itemsDir).filter((x) => x.endsWith('.json'))) {
    const s = JSON.parse(fs.readFileSync(path.join(itemsDir, f), 'utf8'));
    slots.set(s.id, s);
  }
  return fs
    .readdirSync(dataDir)
    .filter((f) => f.endsWith('.json') && f !== 'index.json')
    .sort()
    .map((f) => {
      const data = JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8'));
      return { data, slot: slots.get(data.hospital_id) || {} };
    })
    // Strictly alphabetical A-Z (never ranked by price)
    .sort((a, b) => a.data.hospital_name.localeCompare(b.data.hospital_name, 'en'));
}

function computeMetroRanges(hospitals) {
  return HIGHLIGHT_PROCS.map((proc) => {
    let negMin = Infinity;
    let negMax = -Infinity;
    let cashMin = Infinity;
    let cashMax = -Infinity;
    let negCount = 0;
    let cashCount = 0;

    for (const h of hospitals) {
      const r = h.data.procedures[proc.code];
      if (!r) continue;
      if (r.min_negotiated !== null && r.max_negotiated !== null) {
        negMin = Math.min(negMin, r.min_negotiated);
        negMax = Math.max(negMax, r.max_negotiated);
        negCount++;
      }
      if (r.cash_price !== null) {
        cashMin = Math.min(cashMin, r.cash_price);
        cashMax = Math.max(cashMax, r.cash_price);
        cashCount++;
      }
    }

    return {
      ...proc,
      negRange: negCount > 0 ? `${fmtDollar(negMin)} – ${fmtDollar(negMax)}` : 'Not listed',
      cashRange: cashCount > 0 ? `${fmtDollar(cashMin)} – ${fmtDollar(cashMax)}` : 'Not listed',
      negCount,
      cashCount
    };
  });
}

function formatCellRange(rec) {
  if (!rec) return { primary: 'Not listed', cash: null };
  const mn = fmtDollar(rec.min_negotiated);
  const mx = fmtDollar(rec.max_negotiated);
  const cash = fmtDollar(rec.cash_price);
  if (mn && mx) {
    return {
      primary: mn === mx ? mn : `${mn} – ${mx}`,
      cash: cash ? `Cash ${cash}` : 'Cash not listed'
    };
  }
  if (cash) return { primary: `Cash ${cash}`, cash: null };
  return { primary: 'Not listed', cash: null };
}

function buildDesktopHtml(hospitals, ranges, charityMap) {
  const sample = hospitals.slice(0, 3);
  const fapCount = [...charityMap.values()].filter((c) => c.fap_verified && c.fap_url).length;
  const tilesHtml = ranges
    .map(
      (r) => `
      <div class="tile">
        <div class="tile-head">
          <div class="tile-name">${esc(r.name)}</div>
          <div class="tile-detail">${esc(r.detail)}</div>
        </div>
        <div class="tile-label">Insurance-negotiated range</div>
        <div class="tile-range">${esc(r.negRange)}</div>
        <div class="tile-cash">
          <span class="cash-pill">Cash price range</span>
          <span class="cash-val">${esc(r.cashRange)}</span>
        </div>
      </div>`
    )
    .join('');

    const snapshotHtml = sample
    .map((h) => {
      const st = h.data.state || h.slot.state || 'TX';
      const city = (h.data.city || h.slot.city) && st ? `${h.data.city || h.slot.city}, ${st}` : 'US Metro';
      const rows = HIGHLIGHT_PROCS.map((p) => {
        const c = formatCellRange(h.data.procedures[p.code]);
        return `
          <div class="snap-row">
            <span class="snap-proc">${esc(p.name)}</span>
            <span class="snap-price">
              <strong>${esc(c.primary)}</strong>${c.cash ? `<span class="snap-cash"> · ${esc(c.cash)}</span>` : ''}
            </span>
          </div>`;
      }).join('');
      const cc = charityBadgeText(charityMap.get(h.data.hospital_id));
      return `
        <div class="snap-card">
          <div class="snap-city">${esc(city)}</div>
          <div class="snap-name">${esc(h.data.hospital_name)}</div>
          <div class="snap-rows">${rows}</div>
          <div class="snap-cc">${esc(cc)}</div>
        </div>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1600px;
    height: 1000px;
    overflow: hidden;
    background: #faf9f6;
    color: #16181d;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .page {
    width: 1600px;
    height: 1000px;
    display: flex;
    flex-direction: column;
  }
  .hero {
    background: linear-gradient(135deg, #0d2633 0%, #13394a 100%);
    color: #ffffff;
    padding: 38px 56px 34px;
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 32px;
  }
  .eyebrow {
    font-size: 14px;
    font-weight: 700;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: #8ed6ce;
    margin-bottom: 10px;
  }
  h1 {
    font-size: 46px;
    line-height: 1.08;
    font-weight: 800;
    letter-spacing: -0.02em;
    margin-bottom: 12px;
  }
  .subtitle {
    font-size: 19px;
    line-height: 1.38;
    color: #d6e4ea;
    max-width: 1120px;
    font-weight: 400;
  }
  .badge-col {
    flex-shrink: 0;
    text-align: right;
  }
  .count-pill {
    display: inline-block;
    background: rgba(255, 255, 255, 0.12);
    border: 1px solid rgba(142, 214, 206, 0.45);
    color: #ffffff;
    padding: 10px 18px;
    border-radius: 999px;
    font-size: 15px;
    font-weight: 700;
    letter-spacing: 0.01em;
  }
  .body {
    flex: 1;
    padding: 28px 56px 26px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 20px;
  }
  .section-label {
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #525866;
    margin-bottom: 12px;
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 20px;
  }
  .tile {
    background: #ffffff;
    border: 1.5px solid #dfddd6;
    border-radius: 14px;
    padding: 20px 22px;
    box-shadow: 0 2px 8px rgba(15, 43, 56, 0.04);
    display: flex;
    flex-direction: column;
  }
  .tile-head {
    margin-bottom: 14px;
    padding-bottom: 12px;
    border-bottom: 1px solid #efede7;
  }
  .tile-name {
    font-size: 21px;
    font-weight: 800;
    color: #0f2b38;
    line-height: 1.2;
  }
  .tile-detail {
    font-size: 13px;
    color: #646b7a;
    margin-top: 3px;
  }
  .tile-label {
    font-size: 12px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #646b7a;
    margin-bottom: 4px;
  }
  .tile-range {
    font-size: 31px;
    font-weight: 800;
    color: #0f2b38;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    margin-bottom: 14px;
  }
  .tile-cash {
    margin-top: auto;
    background: #e9f4f3;
    border: 1px solid #c3e2de;
    border-radius: 8px;
    padding: 9px 12px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }
  .cash-pill {
    font-size: 12px;
    font-weight: 700;
    color: #0f6b64;
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .cash-val {
    font-size: 15px;
    font-weight: 800;
    color: #0c5650;
    font-variant-numeric: tabular-nums;
  }
  .snap-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 20px;
  }
  .snap-card {
    background: #ffffff;
    border: 1.5px solid #dfddd6;
    border-radius: 14px;
    padding: 18px 20px 16px;
    box-shadow: 0 2px 8px rgba(15, 43, 56, 0.04);
  }
  .snap-city {
    font-size: 11.5px;
    font-weight: 700;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: #0f6b64;
    margin-bottom: 4px;
  }
  .snap-name {
    font-size: 18px;
    font-weight: 800;
    color: #16181d;
    line-height: 1.25;
    margin-bottom: 12px;
    min-height: 26px;
  }
  .snap-rows {
    border-top: 1px solid #efede7;
    padding-top: 8px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .snap-row {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 10px;
    font-size: 13.5px;
  }
  .snap-proc {
    color: #4b5260;
    font-weight: 600;
    white-space: nowrap;
  }
  .snap-price {
    color: #0f2b38;
    text-align: right;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .snap-cash {
    color: #0f6b64;
    font-weight: 600;
    font-size: 12.5px;
  }
  .snap-cc {
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px dashed #dfddd6;
    font-size: 12px;
    font-weight: 700;
    color: #0f6b64;
  }
  .notice-bar {
    background: #f6f3e8;
    border: 1.5px solid #d6c89a;
    border-radius: 10px;
    padding: 14px 22px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 20px;
    color: #4a3d14;
    font-size: 16px;
    font-weight: 700;
  }
  .notice-right {
    font-size: 14px;
    font-weight: 600;
    color: #6b5820;
    white-space: nowrap;
  }
</style>
</head>
<body>
  <div class="page">
    <div class="hero">
      <div>
        <div class="eyebrow">45 CFR PART 180 · IRS 501(r) CHARITY CARE · NO SURPRISES ACT</div>
        <h1>US Hospital Price Atlas &amp; Free Bill-Fighter</h1>
        <p class="subtitle">${hospitals.length} verified hospitals across Top 10 US Metros &amp; Texas · Compare published CMS prices, screen ${fapCount} verified financial assistance policies (2026 HHS FPL), and build itemized 1-click dispute packets locally.</p>
      </div>
      <div class="badge-col">
        <span class="count-pill">${hospitals.length} Hospitals · Free Bill-Fighter · A–Z</span>
      </div>
    </div>

    <div class="body">
      <div>
        <div class="section-label">Published Price Ranges Across All ${hospitals.length} US Hospitals (Actual Min–Max · No Rankings)</div>
        <div class="tiles">${tilesHtml}</div>
      </div>

      <div>
        <div class="section-label">Price &amp; 501(r) Charity Care Snapshot — First 3 of ${hospitals.length} US Hospitals (A–Z)</div>
        <div class="snap-grid">${snapshotHtml}</div>
      </div>

      <div class="notice-bar">
        <span>Published by the hospital; not a bill, quote or estimate of what you pay. All Bill-Fighter math runs locally in browser.</span>
        <span class="notice-right">CMS MRFs + IRS 501(r) · loopfunder.com</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function buildMobileHtml(hospitals, ranges, charityMap) {
  const sample = hospitals.slice(0, 3);
  const fapCount = [...charityMap.values()].filter((c) => c.fap_verified && c.fap_url).length;
  const tilesHtml = ranges
    .map(
      (r) => `
      <div class="tile">
        <div class="tile-name">${esc(r.name)}</div>
        <div class="tile-label">Insurance range</div>
        <div class="tile-range">${esc(r.negRange)}</div>
        <div class="tile-cash">Cash: <strong>${esc(r.cashRange)}</strong></div>
      </div>`
    )
    .join('');

  const sampleHtml = sample
    .map((h) => {
      const mri = formatCellRange(h.data.procedures['70551']);
      const er = formatCellRange(h.data.procedures['99284']);
      const cc = charityBadgeText(charityMap.get(h.data.hospital_id));
      return `
      <div class="hosp-row">
        <div class="hosp-name">${esc(h.data.hospital_name)}</div>
        <div class="hosp-prices">
          <span><strong>Brain MRI:</strong> ${esc(mri.primary)}${mri.cash ? ` (${esc(mri.cash)})` : ''}</span>
          <span><strong>ER Level 4:</strong> ${esc(er.primary)}${er.cash ? ` (${esc(er.cash)})` : ''} · <strong style="color:#0f2b38;">${esc(cc)}</strong></span>
        </div>
      </div>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 800px;
    height: 1000px;
    overflow: hidden;
    background: #faf9f6;
    color: #16181d;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .page {
    width: 800px;
    height: 1000px;
    display: flex;
    flex-direction: column;
  }
  .hero {
    background: linear-gradient(135deg, #0d2633 0%, #13394a 100%);
    color: #ffffff;
    padding: 32px 34px 28px;
  }
  .eyebrow {
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #8ed6ce;
    margin-bottom: 8px;
  }
  h1 {
    font-size: 36px;
    line-height: 1.12;
    font-weight: 800;
    letter-spacing: -0.02em;
    margin-bottom: 10px;
  }
  .subtitle {
    font-size: 16.5px;
    line-height: 1.38;
    color: #d6e4ea;
  }
  .body {
    flex: 1;
    padding: 22px 34px 24px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 16px;
  }
  .section-label {
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: #525866;
    margin-bottom: 10px;
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 14px;
  }
  .tile {
    background: #ffffff;
    border: 1.5px solid #dfddd6;
    border-radius: 12px;
    padding: 15px 17px;
  }
  .tile-name {
    font-size: 18px;
    font-weight: 800;
    color: #0f2b38;
    margin-bottom: 8px;
  }
  .tile-label {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #646b7a;
    margin-bottom: 2px;
  }
  .tile-range {
    font-size: 26px;
    font-weight: 800;
    color: #0f2b38;
    font-variant-numeric: tabular-nums;
    margin-bottom: 8px;
  }
  .tile-cash {
    font-size: 13.5px;
    color: #0f6b64;
    background: #e9f4f3;
    border: 1px solid #c3e2de;
    border-radius: 6px;
    padding: 6px 10px;
    font-variant-numeric: tabular-nums;
  }
  .hosp-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .hosp-row {
    background: #ffffff;
    border: 1.5px solid #dfddd6;
    border-radius: 12px;
    padding: 13px 16px;
  }
  .hosp-name {
    font-size: 16.5px;
    font-weight: 800;
    color: #16181d;
    margin-bottom: 5px;
  }
  .hosp-prices {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 13.5px;
    color: #3d4452;
    font-variant-numeric: tabular-nums;
  }
  .hosp-prices strong {
    color: #0f6b64;
  }
  .notice-bar {
    background: #f6f3e8;
    border: 1.5px solid #d6c89a;
    border-radius: 10px;
    padding: 13px 16px;
    color: #4a3d14;
    font-size: 14px;
    font-weight: 700;
    text-align: center;
  }
</style>
</head>
<body>
  <div class="page">
    <div class="hero">
      <div class="eyebrow">45 CFR 180 · IRS 501(r) · ${hospitals.length} HOSPITALS (A–Z)</div>
      <h1>US Hospital Price Atlas &amp; Free Bill-Fighter</h1>
      <p class="subtitle">${hospitals.length} verified US hospitals · Compare published CMS prices, check ${fapCount} verified financial assistance policies, and generate dispute packets locally.</p>
    </div>

    <div class="body">
      <div>
        <div class="section-label">Published Price Ranges Across ${hospitals.length} US Hospitals</div>
        <div class="tiles">${tilesHtml}</div>
      </div>

      <div>
        <div class="section-label">Price &amp; 501(r) Snapshot (First 3 of ${hospitals.length} · A–Z)</div>
        <div class="hosp-list">${sampleHtml}</div>
      </div>

      <div class="notice-bar">
        Published by the hospital; not a bill, quote or estimate of what you pay. Runs 100% locally.
      </div>
    </div>
  </div>
</body>
</html>`;
}

function renderHtmlToJpeg(chromePath, html, width, height, outJpg) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hospital-shot-'));
  const htmlPath = path.join(tmpDir, 'shot.html');
  const pngPath = path.join(tmpDir, 'shot.png');
  try {
    fs.writeFileSync(htmlPath, html, 'utf8');
    execFileSync(
      chromePath,
      [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--force-device-scale-factor=1',
        `--window-size=${width},${height}`,
        `--screenshot=${pngPath}`,
        `file://${htmlPath}`
      ],
      { stdio: 'pipe' }
    );
    execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '92', pngPath, '--out', outJpg], {
      stdio: 'pipe'
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function main() {
  const chromePath = findChrome();
  const hospitals = loadHospitals();
  const charityMap = loadCharityCareMap();
  const ranges = computeMetroRanges(hospitals);
  fs.mkdirSync(path.resolve('shots'), { recursive: true });

  renderHtmlToJpeg(chromePath, buildDesktopHtml(hospitals, ranges, charityMap), 1600, 1000, path.resolve('shots/world.jpg'));
  renderHtmlToJpeg(
    chromePath,
    buildMobileHtml(hospitals, ranges, charityMap),
    800,
    1000,
    path.resolve('shots/world-mobile.jpg')
  );

  console.log(`Rendered shots/world.jpg (1600x1000) and shots/world-mobile.jpg (800x1000) from ${hospitals.length} hospitals.`);
}

main();
