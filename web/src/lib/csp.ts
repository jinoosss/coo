/**
 * The Content-Security-Policy of the built app, written into dist/_headers
 * by the build (vite.config.ts). The browser keeps unclaimed link secrets
 * in localStorage, so injected script must have nowhere to load from and
 * nowhere to send them: scripts come from this site only, and requests go
 * only to this site, the RPC, the keeper and the token logo list (read-only
 * GETs under one GitHub path).
 *
 * Claim pages (/c/…) get a policy of their own that also allows Cloudflare
 * Turnstile (its script, its iframe, and the inline styles of its widget),
 * which shared QR campaigns use. Every other page (create, manage, print,
 * where a creator's link secrets are read) allows no third-party script and
 * no inline style. The app moves off a claim page with a full page load
 * (router.tsx), so a page never runs under the claim page's policy or keeps
 * a script loaded there.
 */

/** Cloudflare Turnstile: its script and its challenge iframe. */
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

/**
 * Token logos: onbloc/gno-token-resource, one GRC20 list per chain plus
 * the images it points to (lib/tokenLogos.ts). Allowed by path, not by host.
 */
export const TOKEN_RESOURCE = 'https://raw.githubusercontent.com/onbloc/gno-token-resource/main/';

/** The origin of an http(s) URL; throws on anything else. */
export function originOf(url: string): string {
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`not an http(s) URL: ${url}`);
  return u.origin;
}

/** The policy of the site, or with turnstile of the claim pages (Turnstile's script, iframe and inline widget styles). */
export function buildCsp(o: { rpcUrl: string; keeperUrl: string; turnstile?: boolean }): string {
  const connect = [...new Set(["'self'", originOf(o.rpcUrl), originOf(o.keeperUrl)]), TOKEN_RESOURCE];
  return [
    "default-src 'self'",
    o.turnstile ? `script-src 'self' ${TURNSTILE_ORIGIN}` : "script-src 'self'",
    // The app sets styles through the DOM (React style props), which a policy does not block;
    // only Turnstile's widget needs inline styles.
    o.turnstile ? "style-src 'self' 'unsafe-inline'" : "style-src 'self'",
    // QR codes are data: images; token logos come from the token list.
    `img-src 'self' data: ${TOKEN_RESOURCE}`,
    `connect-src ${connect.join(' ')}`,
    o.turnstile ? `frame-src ${TURNSTILE_ORIGIN}` : "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
}

/** The two policies the build writes: the site's, and the claim pages'. */
export interface Policies {
  site: string;
  claim: string;
}

export function buildPolicies(o: { rpcUrl: string; keeperUrl: string }): Policies {
  return { site: buildCsp(o), claim: buildCsp({ ...o, turnstile: true }) };
}

export type CspMode = 'enforce' | 'report-only' | 'off';

const SITE_LINE = /^([ \t]*)Content-Security-Policy: __COO_CSP__[ \t]*\r?\n/m;
const CLAIM_LINE = /^([ \t]*)Content-Security-Policy: __COO_CSP_CLAIM__[ \t]*\r?\n/m;
/** The claim pages' rule drops the site policy before setting its own. */
const DETACH_LINE = /^([ \t]*)! Content-Security-Policy[ \t]*\r?\n/m;

/**
 * Fills the CSP placeholder lines of public/_headers (the site's, and the
 * claim pages' that detaches it first). mode "report-only" sends
 * Content-Security-Policy-Report-Only (the browser logs violations without
 * blocking), "off" drops the lines.
 */
export function applyCsp(headers: string, policies: Policies, mode: CspMode): string {
  for (const [re, what] of [
    [SITE_LINE, '__COO_CSP__'],
    [CLAIM_LINE, '__COO_CSP_CLAIM__'],
    [DETACH_LINE, '! Content-Security-Policy'],
  ] as const) {
    if (!re.test(headers)) throw new Error(`_headers has no "${what.startsWith('!') ? what : `Content-Security-Policy: ${what}`}" line`);
  }
  if (mode === 'off') return headers.replace(SITE_LINE, '').replace(CLAIM_LINE, '').replace(DETACH_LINE, '');
  const name = mode === 'report-only' ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy';
  return headers
    .replace(SITE_LINE, (_, indent: string) => `${indent}${name}: ${policies.site}\n`)
    .replace(DETACH_LINE, (_, indent: string) => `${indent}! ${name}\n`)
    .replace(CLAIM_LINE, (_, indent: string) => `${indent}${name}: ${policies.claim}\n`);
}

const HSTS_LINE = /^([ \t]*)Strict-Transport-Security: max-age=31536000[ \t]*\r?\n/m;

/**
 * Adds includeSubDomains to the HSTS header when the operator opts in
 * (COO_HSTS_INCLUDE_SUBDOMAINS=true): it binds every subdomain of the
 * site's domain to HTTPS for a year, which only the domain's owner can
 * decide.
 */
export function applyHsts(headers: string, includeSubDomains: boolean): string {
  if (!HSTS_LINE.test(headers)) throw new Error('_headers has no "Strict-Transport-Security: max-age=31536000" line');
  return includeSubDomains ? headers.replace(HSTS_LINE, (_, indent: string) => `${indent}Strict-Transport-Security: max-age=31536000; includeSubDomains\n`) : headers;
}

const COOP_LINE = /^[ \t]*Cross-Origin-Opener-Policy: same-origin[ \t]*\r?\n/m;

/**
 * dist/_headers from public/_headers: the policies filled in for mode, HSTS
 * as the operator chose. Throws when the template lacks a line the site
 * relies on (the placeholders, HSTS, Cross-Origin-Opener-Policy).
 */
export function buildHeaders(template: string, o: { rpcUrl: string; keeperUrl: string; mode: CspMode; includeSubDomains: boolean }): string {
  if (!COOP_LINE.test(template)) throw new Error('_headers has no "Cross-Origin-Opener-Policy: same-origin" line');
  return applyHsts(applyCsp(template, buildPolicies(o), o.mode), o.includeSubDomains);
}

export function hstsIncludeSubDomains(v: string | undefined): boolean {
  if (v === undefined || v === '' || v === 'false' || v === '0') return false;
  if (v === 'true' || v === '1') return true;
  throw new Error(`COO_HSTS_INCLUDE_SUBDOMAINS must be true or false (got "${v}")`);
}

export function cspMode(v: string | undefined): CspMode {
  if (v === undefined || v === '' || v === 'enforce') return 'enforce';
  if (v === 'report-only' || v === 'off') return v;
  throw new Error(`COO_CSP must be enforce, report-only or off (got "${v}")`);
}

/**
 * Why a build may not use this CSP mode, or null. A deployable build (not a
 * preview, not COO_ALLOW_DEV_DEFAULTS) keeps a policy: "off" would serve the
 * page that holds link secrets with none. "report-only" stays possible, to
 * find what a policy breaks while the browser still reports it.
 */
export function cspModeProblem(mode: CspMode, deployable: boolean): string | null {
  return deployable && mode === 'off' ? 'COO_CSP=off on a deployable build: the site would have no Content-Security-Policy. Use COO_CSP=report-only to debug a policy.' : null;
}
