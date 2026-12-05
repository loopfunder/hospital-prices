/**
 * Byte-deterministic canonical serializer for hospital-prices `prices.json`.
 *
 * Guarantees:
 * - Recursively sorted object keys
 * - Currency fields formatted as fixed 2-decimal JSON numbers (valid RFC 8259)
 * - No timestamps
 * - UTF-8, LF line endings, trailing newline
 */

const CURRENCY_KEYS = new Set([
  'cash_price',
  'gross_charge',
  'max_negotiated',
  'min_negotiated'
]);

export function round2(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function serializeValue(value, key, indent) {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Non-finite numeric value for key "${key}"`);
    }
    if (CURRENCY_KEYS.has(key)) {
      return round2(value).toFixed(2);
    }
    return String(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const nextIndent = indent + 2;
    const pad = ' '.repeat(nextIndent);
    const closePad = ' '.repeat(indent);
    const items = value.map((v) => `${pad}${serializeValue(v, '', nextIndent)}`);
    return `[\n${items.join(',\n')}\n${closePad}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    if (keys.length === 0) return '{}';
    const nextIndent = indent + 2;
    const pad = ' '.repeat(nextIndent);
    const closePad = ' '.repeat(indent);
    const entries = keys.map(
      (k) => `${pad}${JSON.stringify(k)}: ${serializeValue(value[k], k, nextIndent)}`
    );
    return `{\n${entries.join(',\n')}\n${closePad}}`;
  }
  throw new Error(`Unsupported value type "${typeof value}" for key "${key}"`);
}

export function serializeCanonicalPrices(record) {
  return serializeValue(record, '', 0) + '\n';
}
