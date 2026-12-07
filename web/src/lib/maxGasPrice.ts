/**
 * The site's gas price limit (VITE_MAX_GAS_PRICE): ugnot per 1000 gas, the
 * unit of the keeper's COO_MAX_GAS_PRICE ("3", "2.5"). Kept free of imports:
 * config.ts and the build check (buildEnv.ts) both read it.
 */

/** Decimal places a limit may have; limits are kept scaled by 10^PRICE_DECIMALS. */
export const PRICE_DECIMALS = 6;

const LIMIT_RE = /^\d+(\.\d{1,6})?$/;

/** Whether v is a usable limit: a positive decimal with at most 6 decimals. */
export function validMaxGasPrice(v: string): boolean {
  return LIMIT_RE.test(v) && parseMaxGasPrice(v) !== null;
}

/** The limit scaled by 10^6, or null when unset or not a positive decimal. */
export function parseMaxGasPrice(v: string | undefined): bigint | null {
  const s = v?.trim() ?? '';
  if (!LIMIT_RE.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  const n = BigInt(whole!) * 10n ** BigInt(PRICE_DECIMALS) + BigInt(frac.padEnd(PRICE_DECIMALS, '0'));
  return n > 0n ? n : null;
}
