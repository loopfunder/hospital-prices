/**
 * Adapter: The Hospital at Westlake Medical Center (westlake-medical-center)
 *
 * Westlake Medical Center publishes a CMS v2.0.0 Tall CSV at its cms-hpt.txt
 * `mrf-url` that deviates from the strict CMS template in three ways:
 *   1. Column 0 prepends sequential Excel row numbers (1, 2, 3, ...).
 *   2. Headers are ALL-CAPS (e.g. HOSPITAL_NAME, DESCRIPTION, STANDARD_CHARGE|GROSS).
 *   3. A trailing constant marker column ("WESTLAKE") is appended to every row.
 *
 * This adapter strips the leading row-number column and optional trailing
 * "WESTLAKE" marker column during streaming CSV parsing while preserving
 * exact SHA-256 and byte-count hashing over the raw unmodified source bytes.
 */

export const name = 'westlake-medical-center';

export const description =
  'Strips prepended Excel row numbers (col A) and trailing WESTLAKE marker column from Westlake Medical Center CMS v2.0.0 CSV.';

export function transformWestlakeCols(cols, recordNum) {
  if (recordNum === 1) {
    const c0 = (cols[0] || '').trim();
    const c1 = (cols[1] || '').trim().toLowerCase();
    if (!/^[0-9]+$/.test(c0) || c1 !== 'hospital_name') {
      throw new Error(
        `Westlake adapter mismatch: row 1 expected [<row_num>, "hospital_name", ...], got [${JSON.stringify(c0)}, ${JSON.stringify(c1)}]`
      );
    }
  }
  if (recordNum === 3) {
    const c0 = (cols[0] || '').trim();
    const c1 = (cols[1] || '').trim().toLowerCase();
    if (!/^[0-9]+$/.test(c0) || c1 !== 'description') {
      throw new Error(
        `Westlake adapter mismatch: row 3 expected [<row_num>, "description", ...], got [${JSON.stringify(c0)}, ${JSON.stringify(c1)}]`
      );
    }
  }

  let out = cols.slice(1);
  if (out.length > 0 && (out[out.length - 1] || '').trim().toUpperCase() === 'WESTLAKE') {
    out = out.slice(0, -1);
  }
  return out;
}

export function createExtractorOptions() {
  return {
    transformCsvCols: transformWestlakeCols
  };
}
