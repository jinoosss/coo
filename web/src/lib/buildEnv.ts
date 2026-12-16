/**
 * Checks the VITE_* variables of a build (vite.config.ts). Without them the
 * app falls back to the local dev chain, RPC and keeper (src/config.ts): a
 * build missing one would ship pointing at localhost, so a build fails
 * unless the dev defaults are asked for (COO_ALLOW_DEV_DEFAULTS=1). Dev
 * wallets, whose mnemonics are public, are refused on any chain but "dev".
 */

import { validMaxGasPrice } from './maxGasPrice';

/**
 * Variables a deployable build must set: their defaults point at the local
 * dev chain and keeper. VITE_REALM is optional, since its default is the
 * canonical realm path (gno.land/r/nym-pigeon999/rc2/coo).
 */
export const REQUIRED_BUILD_VARS = ['VITE_CHAIN_ID', 'VITE_RPC_URL', 'VITE_KEEPER_URL'] as const;

/** The required variables a build's environment lacks. */
export function missingBuildVars(env: Record<string, string | undefined>): string[] {
  return REQUIRED_BUILD_VARS.filter((k) => (env[k] ?? '').trim() === '');
}

/** Problems with a build's environment; empty when it may be built. */
export function buildEnvProblems(env: Record<string, string | undefined>, allowDevDefaults: boolean): string[] {
  const out: string[] = [];
  const set = (k: string) => (env[k] ?? '').trim() !== '';
  if (!allowDevDefaults) {
    const missing = missingBuildVars(env);
    if (missing.length) {
      out.push(`${missing.join(', ')} not set: the build would use the local dev defaults. Set them, or COO_ALLOW_DEV_DEFAULTS=1 for a build that is not deployed.`);
    }
  }
  const chainId = set('VITE_CHAIN_ID') ? env.VITE_CHAIN_ID!.trim() : 'dev';
  if (env.VITE_DEV_WALLET === 'true' && chainId !== 'dev') {
    out.push(`VITE_DEV_WALLET=true on chain "${chainId}": dev wallets (public mnemonics) are for the local "dev" chain only.`);
  }
  if (set('VITE_SITE_ORIGIN')) {
    const v = env.VITE_SITE_ORIGIN!.trim();
    let ok = false;
    try {
      const u = new URL(v);
      ok = (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === v.replace(/\/$/, '');
    } catch {
      ok = false;
    }
    if (!ok) out.push(`VITE_SITE_ORIGIN must be an origin such as https://coo.example (scheme and host, no path), got "${v}".`);
  }
  if (set('VITE_SITE_URL') && !validSiteUrl(env.VITE_SITE_URL!.trim())) {
    out.push(`VITE_SITE_URL must be an https URL such as https://coo.example (no credentials, query, fragment, quotes or markup), got "${env.VITE_SITE_URL}".`);
  }
  if (set('VITE_MAX_GAS_PRICE') && !validMaxGasPrice(env.VITE_MAX_GAS_PRICE!.trim())) {
    out.push(`VITE_MAX_GAS_PRICE must be a positive number of ugnot per 1000 gas with at most 6 decimals (e.g. 3 or 2.5), got "${env.VITE_MAX_GAS_PRICE}".`);
  }
  return out;
}

/** Settings a deployable build should have but can do without (the build warns). */
export function buildEnvWarnings(env: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  if ((env.VITE_MAX_GAS_PRICE ?? '').trim() === '') {
    out.push('VITE_MAX_GAS_PRICE is not set: wallet transactions are sent at whatever gas price the RPC reports.');
  }
  return out;
}

/**
 * Where the local Vite servers (dev, preview) listen: this machine only
 * (localhost) unless COO_WEB_HOST opts in. "all" (or "true") listens on
 * every interface, so other devices on the network can open the app; any
 * other value is a host name or IP address to bind.
 */
export function devServerHost(v: string | undefined): string | true {
  const s = v?.trim() ?? '';
  if (s === '') return 'localhost';
  if (s === 'all' || s === 'true') return true;
  if (!/^[A-Za-z0-9.:-]+$/.test(s)) throw new Error(`COO_WEB_HOST must be all, a host name or an IP address (got "${v}")`);
  return s;
}

export function allowDevDefaults(v: string | undefined): boolean {
  return v === '1' || v === 'true';
}

/** Characters that never belong in a URL written into index.html: quotes, markup, backslashes, whitespace. */
const UNSAFE_URL_CHARS = /["'<>`\\\s]/;

/**
 * Whether v may be the base of link-preview URLs (VITE_SITE_URL): an https
 * URL with a host, an optional path, and nothing that could leave the
 * attribute it is written into (index.html).
 */
export function validSiteUrl(v: string): boolean {
  if (UNSAFE_URL_CHARS.test(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname !== '' && !u.username && !u.password && !u.search && !u.hash && !v.includes('?') && !v.includes('#');
  } catch {
    return false;
  }
}

/**
 * The absolute base of link-preview URLs (og:image in index.html):
 * VITE_SITE_URL, else VITE_SITE_ORIGIN, without a trailing slash. Empty when
 * neither is set: the image URL then stays relative, which some crawlers
 * do not follow. A value that is not a clean http(s) URL is never written
 * into the page (a build refuses it, buildEnvProblems).
 */
export function siteUrlBase(env: Record<string, string | undefined>): string {
  const url = env.VITE_SITE_URL?.trim();
  if (url) return validSiteUrl(url) ? url.replace(/\/+$/, '') : '';
  const origin = env.VITE_SITE_ORIGIN?.trim() ?? '';
  return origin && !UNSAFE_URL_CHARS.test(origin) && /^https?:\/\/[^/]/.test(origin) ? origin.replace(/\/+$/, '') : '';
}
