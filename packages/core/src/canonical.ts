import type { Decision } from './types.js';

const utf8 = new TextEncoder();

function compareUtf8(a: string, b: string): number {
  const x = utf8.encode(a);
  const y = utf8.encode(b);
  const len = Math.min(x.length, y.length);
  for (let i = 0; i < len; i++) {
    if (x[i] !== y[i]) return x[i] - y[i];
  }
  return x.length - y.length;
}

function encodeCanonical(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError(`Unsupported non-integer or unsafe number in canonical decision payload: ${value}`);
    }
    return String(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(encodeCanonical).join(',') + ']';
  }
  if (typeof value !== 'object') {
    throw new TypeError(`Unsupported decision field type: ${typeof value}`);
  }

  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort(compareUtf8);
  const parts: string[] = [];
  for (const k of keys) {
    const v = obj[k];
    if (v === undefined) {
      throw new TypeError(`Unsupported undefined value for decision field "${k}" — omit optional fields instead`);
    }
    parts.push(`${JSON.stringify(k)}:${encodeCanonical(v)}`);
  }
  return '{' + parts.join(',') + '}';
}

/**
 * Produces the deterministic UTF-8 byte sequence signed by A2M v2 Go `trust.CanonicalDecisionBytes`.
 * Keys are sorted recursively in UTF-8 byte order (`sort.Strings`), compact JSON with no whitespace,
 * `ensure_ascii=False`, safe integers as numbers, and decimal amounts preserved verbatim as strings.
 */
export function canonicalDecisionBytes(decision: Decision): Uint8Array {
  return utf8.encode(encodeCanonical(decision));
}
