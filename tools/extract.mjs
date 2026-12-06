#!/usr/bin/env node
/**
 * Zero-dependency streaming extractor for CMS 45 CFR Part 180 Hospital Price
 * Transparency Machine-Readable Files (MRFs).
 *
 * Supports:
 * - CMS Standard JSON (v2.0 / v2.2 / v3.0.0) via incremental object streaming
 * - CMS Standard CSV Tall & Wide (v2.0 / v2.2 / v3.0.0) via streaming line parser
 * - Single-entry ZIP containers (method 8 deflate / method 0 store), including
 *   hospitals that serve ZIP archives under a `.csv` or `.json` URL
 *
 * Computes exact SHA-256 and byte count over the raw source bytes as they stream,
 * and emits a single byte-deterministic, < 64 KiB canonical `prices.json` (no timestamps).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { publicFetch } from './public-fetch.mjs';
import { createJsonDocumentScanner } from './json-document.mjs';
import { getAdapter } from '../adapters/index.mjs';
import { PROCEDURE_CODES, PROCEDURE_CODE_SET } from './procedures.mjs';
import { round2, serializeCanonicalPrices } from './canonical.mjs';

function parsePositiveNumber(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  const s = String(raw).trim();
  if (!s) return null;
  // Reject non-numeric placeholders like "N/A", "See notes", etc.
  if (!/^[0-9]+(\.[0-9]+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function normalizeSetting(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'outpatient' || s === 'inpatient' || s === 'both') return s;
  return 'unknown';
}

function normalizeModifiers(raw) {
  if (!raw) return '';
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x || '').trim().toUpperCase()).filter(Boolean).sort().join('|');
  }
  return String(raw)
    .split(/[|,;\s]+/)
    .map((x) => x.trim().toUpperCase())
    .filter(Boolean)
    .sort()
    .join('|');
}

function makeTierBucket() {
  return {
    grossValues: new Set(),
    cashValues: new Set(),
    minNegotiated: null,
    maxNegotiated: null,
    payerKeys: new Set(),
    rowCount: 0
  };
}

function createAccumulator(maxEntries, maxBytes) {
  // 4 preference tiers per CPT code:
  // 0: unmodified + (outpatient | both)
  // 1: unmodified + other setting (inpatient/unknown)
  // 2: modified + (outpatient | both)
  // 3: modified + other setting
  const map = new Map();
  let entries = 0;
  let retainedBytes = 0;
  map.addValue = (set, value) => {
    if (set.has(value)) return;
    retainedBytes += typeof value === 'string' ? Buffer.byteLength(value) : 8;
    if (retainedBytes > maxBytes) throw new Error('Accumulator retained byte limit exceeded');
    if (++entries > maxEntries) throw new Error('Accumulator unique value limit exceeded');
    set.add(value);
  };
  for (const code of PROCEDURE_CODES) {
    map.set(code, [makeTierBucket(), makeTierBucket(), makeTierBucket(), makeTierBucket()]);
  }
  return map;
}

function tierIndex(setting, modifiers) {
  const isMod = modifiers.length > 0;
  const isOut = setting === 'outpatient' || setting === 'both';
  if (!isMod && isOut) return 0;
  if (!isMod && !isOut) return 1;
  if (isMod && isOut) return 2;
  return 3;
}

function recordCharge(acc, code, { setting, modifiers, gross, cash, min, max, payerName, planName, negotiatedDollar }) {
  const tiers = acc.get(code);
  if (!tiers) return;
  const bucket = tiers[tierIndex(setting, modifiers)];
  bucket.rowCount++;

  const g = parsePositiveNumber(gross);
  if (g !== null) acc.addValue(bucket.grossValues, round2(g));

  const c = parsePositiveNumber(cash);
  if (c !== null) acc.addValue(bucket.cashValues, round2(c));

  const mn = parsePositiveNumber(min);
  if (mn !== null) {
    const r = round2(mn);
    if (bucket.minNegotiated === null || r < bucket.minNegotiated) bucket.minNegotiated = r;
    if (bucket.maxNegotiated === null || r > bucket.maxNegotiated) bucket.maxNegotiated = r;
  }

  const mx = parsePositiveNumber(max);
  if (mx !== null) {
    const r = round2(mx);
    if (bucket.maxNegotiated === null || r > bucket.maxNegotiated) bucket.maxNegotiated = r;
    if (bucket.minNegotiated === null || r < bucket.minNegotiated) bucket.minNegotiated = r;
  }

  const nd = parsePositiveNumber(negotiatedDollar);
  if (nd !== null) {
    const r = round2(nd);
    if (bucket.minNegotiated === null || r < bucket.minNegotiated) bucket.minNegotiated = r;
    if (bucket.maxNegotiated === null || r > bucket.maxNegotiated) bucket.maxNegotiated = r;
    const pk = `${String(payerName || '').trim().toUpperCase()}||${String(planName || '').trim().toUpperCase()}`;
    if (pk !== '||') acc.addValue(bucket.payerKeys, pk);
  }
}

function medianOfSortedSet(set) {
  if (set.size === 0) return null;
  const arr = [...set].sort((a, b) => a - b);
  const mid = Math.floor(arr.length / 2);
  if (arr.length % 2 === 1) return round2(arr[mid]);
  return round2((arr[mid - 1] + arr[mid]) / 2);
}

function finalizeProcedures(acc) {
  const procedures = {};
  for (const code of PROCEDURE_CODES) {
    const tiers = acc.get(code);
    // Pick highest-priority non-empty tier
    const chosen = tiers.find((t) => t.rowCount > 0) || makeTierBucket();
    // If chosen tier lacks gross/cash but another unmodified tier has it, keep strictly
    // within chosen tier so gross/cash/min/max come from a consistent setting slice.
    const gross_charge = medianOfSortedSet(chosen.grossValues);
    const cash_price = medianOfSortedSet(chosen.cashValues);
    const min_negotiated = chosen.minNegotiated;
    const max_negotiated = chosen.maxNegotiated;
    const payer_rate_count = chosen.payerKeys.size;

    procedures[code] = {
      cash_price,
      gross_charge,
      max_negotiated,
      min_negotiated,
      payer_rate_count
    };
  }
  return procedures;
}

// ============================================================================
// RFC 4180 CSV parser + CMS Tall/Wide streaming handler
// ============================================================================

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQ = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function hasOddQuotes(str) {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) === 34) count++;
  }
  return (count & 1) === 1;
}

function createCsvProcessor(acc, options = {}) {
  const transformCsvCols = typeof options.transformCsvCols === 'function' ? options.transformCsvCols : null;
  const acceptedCodeTypes = new Set(
    (options.acceptedCodeTypes || ['CPT', 'HCPCS']).map((t) => String(t).trim().toUpperCase())
  );
  const preferFacilityBillingClass = Boolean(options.preferFacilityBillingClass);

  let recordNum = 0;
  let pendingRecord = '';
  let pendingQuoteOdd = false;
  let rem = '';
  let metaHeaders = null;
  let metaValues = null;
  let hospitalName = null;
  let templateVersion = null;
  let layout = null; // 'csv-tall' | 'csv-wide'

  let colMap = null;
  let codeCols = [];
  let widePayerCols = []; // [{ idx, payerName, planName }]
  let idxBillingClass = -1;
  let idxSetting = -1;
  let idxModifiers = -1;
  let idxGross = -1;
  let idxCash = -1;
  let idxMin = -1;
  let idxMax = -1;
  let idxPayer = -1;
  let idxPlan = -1;
  let idxNegDollar = -1;
  let firstChunk = true;

  function parseRow(record, recNum) {
    const parsed = parseCsvLine(record);
    return transformCsvCols ? transformCsvCols(parsed, recNum) : parsed;
  }

  function processRecord(record) {
    recordNum++;
    if (recordNum === 1) {
      const cols = parseRow(record, recordNum).map((c) => c.trim().toLowerCase());
      if (cols[0] !== 'hospital_name') {
        throw new Error(
          `Non-standard CMS CSV: row 1 col 0 is "${cols[0]}", expected "hospital_name" (hospital needs adapter)`
        );
      }
      metaHeaders = cols;
      return;
    }
    if (recordNum === 2) {
      metaValues = parseRow(record, recordNum).map((c) => c.trim());
      const hnIdx = metaHeaders.indexOf('hospital_name');
      const verIdx = metaHeaders.indexOf('version');
      hospitalName = hnIdx >= 0 ? metaValues[hnIdx] || null : null;
      templateVersion = verIdx >= 0 ? metaValues[verIdx] || null : null;
      return;
    }
    if (recordNum === 3) {
      const cols = parseRow(record, recordNum).map((c) => c.trim());
      const lower = cols.map((c) => c.toLowerCase());
      if (lower[0] !== 'description') {
        throw new Error(
          `Non-standard CMS CSV: row 3 col 0 is "${lower[0]}", expected "description" (hospital needs adapter)`
        );
      }
      colMap = new Map(lower.map((c, i) => [c, i]));

      for (let i = 1; i <= 20; i++) {
        const ci = colMap.get(`code|${i}`);
        const ti = colMap.get(`code|${i}|type`);
        if (ci !== undefined && ti !== undefined) {
          codeCols.push([ci, ti]);
        }
      }
      if (codeCols.length === 0) {
        throw new Error('Non-standard CMS CSV: no code|1 and code|1|type columns found');
      }

      idxBillingClass = colMap.get('billing_class') ?? -1;
      idxSetting = colMap.get('setting') ?? -1;
      idxModifiers = colMap.get('modifiers') ?? -1;
      idxGross = colMap.get('standard_charge|gross') ?? -1;
      idxCash = colMap.get('standard_charge|discounted_cash') ?? -1;
      idxMin = colMap.get('standard_charge|min') ?? -1;
      idxMax = colMap.get('standard_charge|max') ?? -1;
      idxPayer = colMap.get('payer_name') ?? -1;
      idxPlan = colMap.get('plan_name') ?? -1;
      idxNegDollar = colMap.get('standard_charge|negotiated_dollar') ?? -1;

      if (idxPayer >= 0 && idxPlan >= 0) {
        layout = 'csv-tall';
      } else {
        // Detect Wide CSV payer columns: standard_charge|<payer>|<plan>|negotiated_dollar
        for (let i = 0; i < cols.length; i++) {
          const parts = cols[i].split('|');
          if (
            parts.length === 4 &&
            parts[0].toLowerCase() === 'standard_charge' &&
            parts[3].toLowerCase() === 'negotiated_dollar'
          ) {
            widePayerCols.push({
              idx: i,
              payerName: parts[1],
              planName: parts[2]
            });
          }
        }
        layout = 'csv-wide';
      }
      return;
    }

    // Fast pre-filter before full CSV parsing (crucial for 15M+ row MRFs)
    let maybeMatch = false;
    for (let i = 0; i < PROCEDURE_CODES.length; i++) {
      if (record.includes(PROCEDURE_CODES[i])) {
        maybeMatch = true;
        break;
      }
    }
    if (!maybeMatch) return;

    const cols = parseRow(record, recordNum);
    if (preferFacilityBillingClass && idxBillingClass >= 0) {
      const bc = (cols[idxBillingClass] || '').trim().toLowerCase();
      if (bc === 'professional') return;
    }

    const matchedCodes = [];
    for (let i = 0; i < codeCols.length; i++) {
      const [ci, ti] = codeCols[i];
      const code = (cols[ci] || '').trim().toUpperCase();
      const type = (cols[ti] || '').trim().toUpperCase();
      if (PROCEDURE_CODE_SET.has(code) && acceptedCodeTypes.has(type)) {
        if (!matchedCodes.includes(code)) matchedCodes.push(code);
      }
    }
    if (matchedCodes.length === 0) return;

    const setting = idxSetting >= 0 ? normalizeSetting(cols[idxSetting]) : 'unknown';
    const modifiers = idxModifiers >= 0 ? normalizeModifiers(cols[idxModifiers]) : '';
    const gross = idxGross >= 0 ? cols[idxGross] : null;
    const cash = idxCash >= 0 ? cols[idxCash] : null;
    const min = idxMin >= 0 ? cols[idxMin] : null;
    const max = idxMax >= 0 ? cols[idxMax] : null;

    if (layout === 'csv-tall') {
      const payerName = idxPayer >= 0 ? cols[idxPayer] : '';
      const planName = idxPlan >= 0 ? cols[idxPlan] : '';
      const negotiatedDollar = idxNegDollar >= 0 ? cols[idxNegDollar] : null;
      for (const code of matchedCodes) {
        recordCharge(acc, code, {
          setting,
          modifiers,
          gross,
          cash,
          min,
          max,
          payerName,
          planName,
          negotiatedDollar
        });
      }
    } else {
      // Wide CSV: record base charge once, then each positive payer negotiated_dollar column
      for (const code of matchedCodes) {
        let sawPayer = false;
        for (let j = 0; j < widePayerCols.length; j++) {
          const wp = widePayerCols[j];
          const nd = cols[wp.idx];
          if (parsePositiveNumber(nd) !== null) {
            sawPayer = true;
            recordCharge(acc, code, {
              setting,
              modifiers,
              gross,
              cash,
              min,
              max,
              payerName: wp.payerName,
              planName: wp.planName,
              negotiatedDollar: nd
            });
          }
        }
        if (!sawPayer) {
          recordCharge(acc, code, {
            setting,
            modifiers,
            gross,
            cash,
            min,
            max,
            payerName: '',
            planName: '',
            negotiatedDollar: null
          });
        }
      }
    }
  }

  function pushLine(line) {
    if (Buffer.byteLength(line) + Buffer.byteLength(pendingRecord) > options.maxRecordBytes) throw new Error('CSV record size limit exceeded');
    if (pendingRecord) {
      pendingRecord += '\n' + line;
      if (hasOddQuotes(line)) pendingQuoteOdd = !pendingQuoteOdd;
      if (!pendingQuoteOdd) {
        const rec = pendingRecord;
        pendingRecord = '';
        processRecord(rec);
      }
      return;
    }
    if (line.includes('"') && hasOddQuotes(line)) {
      pendingRecord = line;
      pendingQuoteOdd = true;
      return;
    }
    if (line.length > 0) processRecord(line);
  }

  return {
    push(textChunk) {
      let chunk = textChunk;
      if (firstChunk) {
        firstChunk = false;
        if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1);
      }
      rem += chunk;
      let start = 0;
      let nl;
      while ((nl = rem.indexOf('\n', start)) !== -1) {
        let end = nl;
        if (end > start && rem.charCodeAt(end - 1) === 13) end--;
        pushLine(rem.slice(start, end));
        start = nl + 1;
      }
      if (start > 0) rem = rem.slice(start);
      if (Buffer.byteLength(rem) + Buffer.byteLength(pendingRecord) > options.maxRecordBytes) throw new Error('CSV record size limit exceeded');
    },
    finish() {
      if (rem.length > 0) {
        const line = rem.endsWith('\r') ? rem.slice(0, -1) : rem;
        rem = '';
        pushLine(line);
      }
      if (pendingQuoteOdd) throw new Error('Incomplete quoted CSV record');
      if (pendingRecord) {
        const rec = pendingRecord;
        pendingRecord = '';
        processRecord(rec);
      }
      if (recordNum < 3) {
        throw new Error(`Incomplete CMS CSV: only ${recordNum} records found`);
      }
      return {
        hospitalName,
        templateVersion: templateVersion || 'unknown',
        format: layout || 'csv-tall',
        recordsProcessed: recordNum
      };
    }
  };
}

// ============================================================================
// CMS Standard JSON (v2.0 / v2.2 / v3.0.0) streaming object scanner
// ============================================================================

function createJsonProcessor(acc, options = {}) {
  const acceptedCodeTypes = new Set(
    (options.acceptedCodeTypes || ['CPT', 'HCPCS']).map((t) => String(t).trim().toUpperCase())
  );
  const preferFacilityBillingClass = Boolean(options.preferFacilityBillingClass);

  function handleItem(jsonStr) {
    let maybeMatch = false;
    for (let i = 0; i < PROCEDURE_CODES.length; i++) {
      if (jsonStr.includes(`"${PROCEDURE_CODES[i]}"`)) {
        maybeMatch = true;
        break;
      }
    }
    if (!maybeMatch) return;

    const item = JSON.parse(jsonStr);
    const matchedCodes = [];
    for (const ci of item.code_information || []) {
      const code = String(ci.code || '').trim().toUpperCase();
      const type = String(ci.type || '').trim().toUpperCase();
      if (PROCEDURE_CODE_SET.has(code) && acceptedCodeTypes.has(type)) {
        if (!matchedCodes.includes(code)) matchedCodes.push(code);
      }
    }
    if (matchedCodes.length === 0) return;

    for (const sc of item.standard_charges || []) {
      if (preferFacilityBillingClass && String(sc.billing_class || '').trim().toLowerCase() === 'professional') {
        continue;
      }
      const setting = normalizeSetting(sc.setting);
      const modifiers = normalizeModifiers(sc.modifier_code ?? sc.modifiers);
      const gross = sc.gross_charge ?? sc.gross ?? null;
      const cash = sc.discounted_cash ?? null;
      const min = sc.minimum ?? null;
      const max = sc.maximum ?? null;
      const payers = Array.isArray(sc.payers_information) ? sc.payers_information : [];

      for (const code of matchedCodes) {
        if (payers.length === 0) {
          recordCharge(acc, code, {
            setting,
            modifiers,
            gross,
            cash,
            min,
            max,
            payerName: '',
            planName: '',
            negotiatedDollar: null
          });
        } else {
          let recordedAny = false;
          for (const pi of payers) {
            const nd = pi.standard_charge_dollar ?? pi.negotiated_dollar ?? null;
            if (parsePositiveNumber(nd) !== null) {
              recordedAny = true;
              recordCharge(acc, code, {
                setting,
                modifiers,
                gross,
                cash,
                min,
                max,
                payerName: pi.payer_name || '',
                planName: pi.plan_name || '',
                negotiatedDollar: nd
              });
            }
          }
          if (!recordedAny) {
            recordCharge(acc, code, {
              setting,
              modifiers,
              gross,
              cash,
              min,
              max,
              payerName: '',
              planName: '',
              negotiatedDollar: null
            });
          }
        }
      }
    }
  }

  return createJsonDocumentScanner(handleItem, options);
}

// ============================================================================
// Core streaming driver: hashes raw bytes, auto-detects ZIP/JSON/CSV
// ============================================================================

export async function extractFromStream(
  byteStream,
  {
    hospitalId,
    hospitalName,
    city = null,
    address = null,
    metro = null,
    state = null,
    sourceUrl,
    adapter = null,
    transformCsvCols = null,
    acceptedCodeTypes = null,
    preferFacilityBillingClass = true,
    limits = {}
  }
) {
  const adapterObj = typeof adapter === 'string' ? getAdapter(adapter) : adapter;
  const adapterOpts = adapterObj?.createExtractorOptions ? adapterObj.createExtractorOptions() : {};
  const resourceLimits = {maxRecordBytes: 32 * 1024 * 1024, maxAccumulatorEntries: 200000, maxAccumulatorBytes: 128 * 1024 * 1024, maxSourceBytes: 32 * 1024 ** 3, maxExpandedBytes: 64 * 1024 ** 3, maxExpansionRatio: 1000, ...limits};
  const processorOpts = {
    maxRecordBytes: resourceLimits.maxRecordBytes,
    transformCsvCols: transformCsvCols || adapterOpts.transformCsvCols || null,
    acceptedCodeTypes: acceptedCodeTypes || adapterOpts.acceptedCodeTypes || null,
    preferFacilityBillingClass: preferFacilityBillingClass || Boolean(adapterOpts.preferFacilityBillingClass)
  };

  const t0 = Date.now();
  const hash = crypto.createHash('sha256');
  let sourceBytes = 0;
  let uncompressedBytes = 0;
  let isZip = false;
  let zipEntryName = null;

  const acc = createAccumulator(resourceLimits.maxAccumulatorEntries, resourceLimits.maxAccumulatorBytes);
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let processor = null;

  let payloadPrefix = '';
  function onPayloadChunk(buf) {
    uncompressedBytes += buf.length;
    if (uncompressedBytes > resourceLimits.maxExpandedBytes) throw new Error('Expanded MRF byte limit exceeded');
    if (isZip && uncompressedBytes > Math.max(1024 * 1024, sourceBytes * resourceLimits.maxExpansionRatio)) throw new Error('ZIP expansion ratio limit exceeded');
    let text = decoder.decode(buf, { stream: true });
    if (!processor) {
      payloadPrefix += text;
      if (Buffer.byteLength(payloadPrefix) > resourceLimits.maxRecordBytes) throw new Error('MRF leading whitespace size limit exceeded');
      const trimmed = payloadPrefix.replace(/^\uFEFF/, '').trimStart();
      if (!trimmed) return;
      processor = trimmed[0] === '{' ? createJsonProcessor(acc, processorOpts) : createCsvProcessor(acc, processorOpts);
      text = payloadPrefix.replace(/^\uFEFF/, '').trimStart();
      payloadPrefix = '';
    }
    processor.push(text);
  }

  let sniffed = false;
  let sniffBuf = Buffer.alloc(0);
  let zipMode = null; // 'deflate' | 'store'
  let zipRemainingStore = 0;
  let inflate = null;
  let inflateDone = false;
  let inflatePromise = null;

  for await (const rawChunk of byteStream) {
    const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    hash.update(buf);
    sourceBytes += buf.length;
    if (sourceBytes > resourceLimits.maxSourceBytes) throw new Error('Source MRF byte limit exceeded');

    if (!sniffed) {
      sniffBuf = Buffer.concat([sniffBuf, buf]);
      if (sniffBuf.length < 4) continue;
      if (sniffBuf.readUInt32LE(0) === 0x04034b50) {
        // ZIP local file header
        if (sniffBuf.length < 30) continue;
        const method = sniffBuf.readUInt16LE(8);
        const compressedSize = sniffBuf.readUInt32LE(18);
        const nameLen = sniffBuf.readUInt16LE(26);
        const extraLen = sniffBuf.readUInt16LE(28);
        const dataStart = 30 + nameLen + extraLen;
        if (sniffBuf.length < dataStart) continue;

        isZip = true;
        zipEntryName = sniffBuf.subarray(30, 30 + nameLen).toString('utf8');
        sniffed = true;
        const firstData = sniffBuf.subarray(dataStart);
        sniffBuf = null;

        if (method === 8) {
          zipMode = 'deflate';
          inflate = zlib.createInflateRaw();
          inflate.on('data', chunk => {
            try { onPayloadChunk(chunk); } catch (error) { inflate.destroy(error); }
          });
          inflatePromise = new Promise((resolve, reject) => {
            inflate.on('end', () => {
              inflateDone = true;
              resolve();
            });
            inflate.on('error', (err) => {
              // Ignore trailing ZIP central directory bytes once stream finishes
              if (inflateDone) resolve();
              else reject(err);
            });
          });
          // Attach a handler immediately; rejection is awaited at the end.
          inflatePromise.catch(() => {});
          if (firstData.length > 0) inflate.write(firstData);
        } else if (method === 0) {
          zipMode = 'store';
          zipRemainingStore = compressedSize;
          const slice = firstData.subarray(0, Math.min(firstData.length, zipRemainingStore));
          zipRemainingStore -= slice.length;
          if (slice.length > 0) onPayloadChunk(slice);
        } else {
          throw new Error(`Unsupported ZIP compression method ${method} for entry "${zipEntryName}"`);
        }
      } else {
        sniffed = true;
        const firstData = sniffBuf;
        sniffBuf = null;
        onPayloadChunk(firstData);
      }
      continue;
    }

    if (zipMode === 'deflate') {
      if (!inflateDone) {
        const ok = inflate.write(buf);
        if (!ok) {
          await new Promise((resolve, reject) => {
            const done = error => { inflate.off('drain', onDrain); inflate.off('error', onError); error ? reject(error) : resolve(); };
            const onDrain = () => done(); const onError = error => done(error);
            inflate.once('drain', onDrain); inflate.once('error', onError);
          });
        }
      }
    } else if (zipMode === 'store') {
      if (zipRemainingStore > 0) {
        const slice = buf.subarray(0, Math.min(buf.length, zipRemainingStore));
        zipRemainingStore -= slice.length;
        if (slice.length > 0) onPayloadChunk(slice);
      }
    } else {
      onPayloadChunk(buf);
    }
  }

  if (zipMode === 'store' && zipRemainingStore > 0) throw new Error('Truncated stored ZIP payload');
  if (!sniffed && sniffBuf.length >= 4 && sniffBuf.readUInt32LE(0) === 0x04034b50) throw new Error('Truncated ZIP header');

  // Handle tiny non-ZIP files (< 4 bytes)
  if (!sniffed && sniffBuf.length > 0) {
    onPayloadChunk(sniffBuf);
  }

  if (inflate && !inflateDone) {
    inflate.end();
  }
  if (inflatePromise) {
    await inflatePromise;
  }

  const tail = decoder.decode();
  if (tail && processor) processor.push(tail);
  if (!processor) {
    throw new Error('Empty MRF stream; no parseable CMS JSON or CSV content');
  }

  const meta = processor.finish();
  const procedures = finalizeProcedures(acc);
  const sourceSha256 = hash.digest('hex');
  const elapsedMs = Date.now() - t0;

  const cleanCity = typeof city === 'string' && city.trim() ? city.trim() : null;
  const cleanAddress = typeof address === 'string' && address.trim() ? address.trim() : null;
  const cleanMetro = typeof metro === 'string' && metro.trim() ? metro.trim() : null;
  const cleanState = typeof state === 'string' && state.trim() ? state.trim() : null;

  const record = {
    ...(cleanAddress ? { address: cleanAddress } : {}),
    attested_original: true,
    ...(cleanCity ? { city: cleanCity } : {}),
    hospital_id: hospitalId,
    hospital_name: hospitalName || meta.hospitalName || hospitalId,
    licence: 'CC0-1.0',
    ...(cleanMetro ? { metro: cleanMetro } : {}),
    procedures,
    source_bytes: sourceBytes,
    source_sha256: sourceSha256,
    source_url: sourceUrl,
    ...(cleanState ? { state: cleanState } : {}),
    template_version: meta.templateVersion
  };

  const canonical = serializeCanonicalPrices(record);

  return {
    record,
    canonical,
    stats: {
      adapter: adapterObj ? adapterObj.name : null,
      elapsed_ms: elapsedMs,
      source_bytes: sourceBytes,
      uncompressed_bytes: uncompressedBytes,
      is_zip: isZip,
      zip_entry: zipEntryName,
      detected_format: meta.format,
      records_processed: meta.recordsProcessed,
      output_bytes: Buffer.byteLength(canonical, 'utf8'),
      output_sha256: crypto.createHash('sha256').update(canonical, 'utf8').digest('hex'),
      peak_rss_mb: Math.round((process.memoryUsage().rss / 1048576) * 10) / 10
    }
  };
}

export async function extractFromUrl(
  sourceUrl,
  { hospitalId, hospitalName, city = null, address = null, metro = null, state = null, adapter = null, slot = null, timeoutMs = 300000 } = {}
) {
  const adapterObj = typeof adapter === 'string' ? getAdapter(adapter) : adapter;
  if (adapterObj?.localFileOnly) {
    throw new Error(
      `Adapter "${adapterObj.name}" is local-file-only and refuses remote fetches (use --local-file <path>)`
    );
  }
  let targetUrl = sourceUrl;
  if (adapterObj?.verifySourceUrl && slot) {
    const verified = await adapterObj.verifySourceUrl(slot);
    targetUrl = verified.mrfUrl || sourceUrl;
  }

  const res = await publicFetch(targetUrl, {
    headers: {
      'User-Agent': 'Loopfunder-HospitalPriceAtlas/0.1 (+https://loopfunder.com)'
    },
    timeoutMs
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${targetUrl}`);
  }
  if (!res.body) {
    throw new Error(`Empty response body from ${targetUrl}`);
  }
  return extractFromStream(Readable.fromWeb(res.body), {
    hospitalId,
    hospitalName,
    city: city ?? slot?.city ?? null,
    address: address ?? slot?.address ?? null,
    metro: metro ?? slot?.metro ?? null,
    state: state ?? slot?.state ?? null,
    sourceUrl: targetUrl,
    adapter: adapterObj
  });
}

export async function extractFromFile(
  filePath,
  { hospitalId, hospitalName, city = null, address = null, metro = null, state = null, sourceUrl, adapter = null, ...opts }
) {
  const stream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
  return extractFromStream(stream, {
    hospitalId,
    hospitalName,
    city,
    address,
    metro,
    state,
    sourceUrl,
    adapter,
    ...opts
  });
}

// ============================================================================
// CLI entrypoint
// ============================================================================

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--slot') args.slot = argv[++i];
    else if (a === '--url' || a === '--source-url') args.url = argv[++i];
    else if (a === '--file' || a === '--local-file') args.file = argv[++i];
    else if (a === '--adapter') args.adapter = argv[++i];
    else if (a === '--id') args.id = argv[++i];
    else if (a === '--name') args.name = argv[++i];
    else if (a === '--city') args.city = argv[++i];
    else if (a === '--address') args.address = argv[++i];
    else if (a === '--metro') args.metro = argv[++i];
    else if (a === '--state') args.state = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--stats') args.stats = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.slot && !args.url && !args.file)) {
    console.error(
      'Usage:\n' +
        '  node tools/extract.mjs --slot desk/items/<id>.json [--adapter <name>] [--out data/hospitals/<id>.json] [--stats]\n' +
        '  node tools/extract.mjs --url <mrf_url> --id <hospital_id> --name "<hospital_name>" [--city "<city>"] [--address "<address>"] [--adapter <name>] [--out <path>] [--stats]\n' +
        '  node tools/extract.mjs --local-file <local_mrf> --slot desk/items/<id>.json [--adapter <name>] [--source-url <url>] [--out <path>] [--stats]'
    );
    process.exit(args.help ? 0 : 1);
  }

  let hospitalId = args.id;
  let hospitalName = args.name;
  let city = args.city ?? null;
  let address = args.address ?? null;
  let metro = args.metro ?? null;
  let state = args.state ?? null;
  let sourceUrl = args.url;
  let adapter = args.adapter || null;
  let slot = null;

  if (args.slot) {
    slot = JSON.parse(fs.readFileSync(args.slot, 'utf8'));
    adapter = adapter || slot.adapter || null;
    if (slot.status === 'permanently_closed') {
      throw new Error(`Slot "${slot.id}" is permanently_closed: ${slot.status_reason || slot.needs_adapter_reason || 'facility closed'}`);
    }
    if (slot.status === 'blocked_by_antibot_challenge' && !args.file) {
      throw new Error(
        `Slot "${slot.id}" is blocked_by_antibot_challenge: ${slot.status_reason || slot.needs_adapter_reason}. Download the official MRF in a browser and pass --local-file <path>.`
      );
    }
    if (slot.status === 'needs_adapter' && !adapter) {
      throw new Error(`Slot "${slot.id}" is marked needs_adapter: ${slot.needs_adapter_reason}`);
    }
    hospitalId = hospitalId || slot.id;
    hospitalName = hospitalName || slot.hospital_name;
    city = city || slot.city || null;
    address = address || slot.address || null;
    metro = metro || slot.metro || null;
    state = state || slot.state || null;
    sourceUrl = sourceUrl || slot.mrf_url || slot.source_page_url;
  }

  if (!hospitalId || !sourceUrl) {
    throw new Error('Both hospital id and source URL are required');
  }

  const adapterObj = adapter ? getAdapter(adapter) : null;
  if (adapterObj?.sanitizeSourceUrl) {
    sourceUrl = adapterObj.sanitizeSourceUrl(sourceUrl);
  }

  const result = args.file
    ? await extractFromFile(args.file, { hospitalId, hospitalName, city, address, metro, state, sourceUrl, adapter: adapterObj })
    : await extractFromUrl(sourceUrl, { hospitalId, hospitalName, city, address, metro, state, adapter: adapterObj, slot });

  if (args.out) {
    fs.writeFileSync(args.out, result.canonical, 'utf8');
  } else {
    process.stdout.write(result.canonical);
  }

  if (args.stats) {
    console.error(JSON.stringify(result.stats, null, 2));
  }
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${fs.realpathSync(process.argv[1])}`).href;
if (isMain) {
  main().catch((err) => {
    console.error(`extract error: ${err.message}`);
    process.exit(1);
  });
}
