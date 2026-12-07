/** Fixed-point amounts for GNOT (6 decimals) and GRC20 tokens (any decimals). */

export interface AssetInfo {
  /** "ugnot" or a grc20reg key ("<token realm path>.<SYMBOL>"). */
  asset: string;
  name: string;
  symbol: string;
  decimals: number;
  native: boolean;
}

export const GNOT: AssetInfo = { asset: 'ugnot', name: 'GNOT', symbol: 'GNOT', decimals: 6, native: true };

/** "1.5" with 6 decimals → 1500000n. Also takes "1." and ".5" (as typed). */
export function parseUnits(input: string, decimals: number): bigint {
  const s = input.trim();
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  const whole = m?.[1] ?? '';
  const frac = m?.[2] ?? '';
  if (!m || (whole === '' && frac === '') || frac.length > decimals || (decimals === 0 && s.includes('.'))) {
    throw new Error(decimals > 0 ? `Enter an amount like 1.5 (max ${decimals} decimals)` : 'Enter a whole number');
  }
  return BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
}

/** Why an amount typed for a token of `decimals` cannot be used, or null when it can. */
export type AmountProblem = 'empty' | 'invalid' | 'tooPrecise' | 'zero';

export function amountProblem(input: string, decimals: number): AmountProblem | null {
  const s = input.trim();
  if (s === '') return 'empty';
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[1] === '' && (m[2] ?? '') === '')) return 'invalid';
  if ((m[2] ?? '').length > decimals || (decimals === 0 && s.includes('.'))) return 'tooPrecise';
  return parseUnits(s, decimals) > 0n ? null : 'zero';
}

/**
 * What an amount field keeps of a keystroke or paste: digits and one point,
 * thousands separators and spaces dropped, and no more fraction digits than
 * the token has. clipped tells that digits past its precision were dropped.
 */
export function cleanAmountInput(raw: string, decimals: number): { value: string; clipped: boolean } {
  let s = raw.replace(/[\s,_]/g, '').replace(/[^\d.]/g, '');
  const dot = s.indexOf('.');
  if (dot >= 0) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '');
  if (dot < 0) return { value: s, clipped: false };
  if (decimals === 0) return { value: s.slice(0, dot), clipped: true };
  const frac = s.slice(dot + 1);
  return frac.length > decimals ? { value: s.slice(0, dot + 1 + decimals), clipped: true } : { value: s, clipped: false };
}

/** The smallest amount of a token, as typed: 6 decimals → "0.000001". */
export function smallestUnit(decimals: number): string {
  return decimals > 0 ? `0.${'0'.repeat(decimals - 1)}1` : '1';
}

/** 1500000n with 6 decimals → "1.5" (thousands separated). */
export function formatUnits(v: bigint, decimals: number): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const whole = a / base;
  const frac = decimals > 0 ? (a % base).toString().padStart(decimals, '0').replace(/0+$/, '') : '';
  return `${neg ? '-' : ''}${whole.toLocaleString('en-US')}${frac ? `.${frac}` : ''}`;
}

/** 1500000n with 6 decimals → "1.5", plain (no separators), for an input field. */
export function toInputUnits(v: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const frac = decimals > 0 ? (v % base).toString().padStart(decimals, '0').replace(/0+$/, '') : '';
  return `${v / base}${frac ? `.${frac}` : ''}`;
}

/** Token realm path of a grc20reg key ("gno.land/r/demo/defi/foo20.FOO" → "gno.land/r/demo/defi/foo20"). */
export function tokenRealm(asset: string): string {
  const i = asset.lastIndexOf('.');
  const slash = asset.lastIndexOf('/');
  if (i <= slash) throw new Error(`"${asset}" is not a grc20reg token key`);
  return asset.slice(0, i);
}
