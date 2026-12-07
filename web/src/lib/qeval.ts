/**
 * Parser for `vm/qeval` results. The node renders each return value with
 * TypedValue.String(): `("hello" string)`, `(42 int64)`, `(true bool)`,
 * `("g1.." .uverse.address)`; multiple results are newline separated.
 * String literals use Go strconv.Quote escaping.
 */

export interface QevalValue {
  /** Decoded value: unquoted for string-like literals, raw literal text otherwise. */
  value: string;
  /** Gno type as printed by the VM (e.g. `string`, `int64`, `.uverse.address`). */
  type: string;
  /** Raw literal as printed (quoted for strings). */
  raw: string;
}

const SIMPLE_ESCAPES: Record<string, string> = {
  a: '\x07',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  '\\': '\\',
  '"': '"',
  "'": "'",
};

/**
 * Decodes a Go double-quoted string literal (strconv.Quote output). `\x` and
 * octal escapes are raw bytes and are reassembled as UTF-8.
 */
export function unquoteGoString(lit: string): string {
  if (lit.length < 2 || lit[0] !== '"' || lit[lit.length - 1] !== '"') {
    throw new Error(`not a quoted string literal: ${lit}`);
  }
  const body = lit.slice(1, -1);
  const bytes: number[] = [];
  const enc = new TextEncoder();
  const pushStr = (s: string) => {
    for (const b of enc.encode(s)) bytes.push(b);
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch !== '\\') {
      // copy a full code point (handles surrogate pairs)
      const cp = body.codePointAt(i)!;
      const s = String.fromCodePoint(cp);
      pushStr(s);
      i += s.length - 1;
      continue;
    }
    const next = body[++i];
    if (next === undefined) throw new Error('invalid trailing backslash in string literal');
    if (next in SIMPLE_ESCAPES) {
      pushStr(SIMPLE_ESCAPES[next]!);
    } else if (next === 'x') {
      bytes.push(parseInt(body.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (next === 'u') {
      pushStr(String.fromCodePoint(parseInt(body.slice(i + 1, i + 5), 16)));
      i += 4;
    } else if (next === 'U') {
      pushStr(String.fromCodePoint(parseInt(body.slice(i + 1, i + 9), 16)));
      i += 8;
    } else if (next >= '0' && next <= '7') {
      bytes.push(parseInt(body.slice(i, i + 3), 8));
      i += 2;
    } else {
      throw new Error(`invalid escape \\${next} in string literal`);
    }
  }
  return new TextDecoder().decode(Uint8Array.from(bytes));
}

function parseLine(line: string): QevalValue {
  const l = line.trim();
  if (!l.startsWith('(') || !l.endsWith(')')) {
    // Unknown rendering; return as-is.
    return { value: l, type: '', raw: l };
  }
  const inner = l.slice(1, -1);
  const sp = inner.lastIndexOf(' ');
  if (sp < 0) return { value: inner, type: '', raw: inner };
  const raw = inner.slice(0, sp);
  const type = inner.slice(sp + 1);
  const value = raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2 ? unquoteGoString(raw) : raw;
  return { value, type, raw };
}

/** Parses a full qeval result into its values (one per returned value). */
export function parseQevalResult(result: string): QevalValue[] {
  if (!result.trim()) return [];
  return result.split('\n').filter((l) => l.trim()).map(parseLine);
}
