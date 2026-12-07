/**
 * Canonical JSON helpers, byte-compatible with @gnolang/tm2-js-client
 * (`sortedJsonStringify` + `encodeCharacterSet`), which is what Adena and the
 * tm2 node use to build sign bytes.
 */

function sortValue(v: unknown): unknown {
  if (typeof v !== 'object' || v === null) return v;
  if (Array.isArray(v)) return v.map(sortValue);
  const obj = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(obj).sort()) out[k] = sortValue(obj[k]);
  return out;
}

/** JSON.stringify with object keys sorted recursively, no whitespace. */
export function sortedJsonStringify(v: unknown): string {
  return JSON.stringify(sortValue(v));
}

/**
 * Escapes `<`, `>` and `&` as `\u003c`, `\u003e`, `\u0026`, mirroring Go's
 * encoding/json HTML-safe output.
 */
export function encodeCharacterSet(s: string): string {
  return s.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}
