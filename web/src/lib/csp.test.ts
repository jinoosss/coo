import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { applyCsp, applyHsts, buildCsp, buildHeaders, buildPolicies, cspMode, cspModeProblem, hstsIncludeSubDomains, originOf, TOKEN_RESOURCE, TURNSTILE_ORIGIN } from './csp';

const HEADERS = readFileSync(new URL('../../public/_headers', import.meta.url), 'utf8');
const POLICIES = { site: 'default-src site', claim: 'default-src claim' };

/** The rules of a _headers file: path pattern → its indented header lines. */
function parseRules(headers: string): Map<string, string[]> {
  const rules = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of headers.split('\n')) {
    if (line.startsWith('#') || line.trim() === '') continue;
    if (!/^\s/.test(line)) rules.set(line.trim(), (current = []));
    else current?.push(line.trim());
  }
  return rules;
}

describe('csp', () => {
  it('allows only this site, the RPC, the keeper and the token logo list', () => {
    const csp = buildCsp({ rpcUrl: 'https://rpc.example.com:443/path?x=1', keeperUrl: 'https://keeper.example.com/' });
    expect(csp).toContain(`connect-src 'self' https://rpc.example.com https://keeper.example.com ${TOKEN_RESOURCE};`);
    expect(csp).toContain(`img-src 'self' data: ${TOKEN_RESOURCE};`);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/unsafe-eval/);
    expect(buildCsp({ rpcUrl: 'http://127.0.0.1:26657', keeperUrl: 'http://127.0.0.1:26657' })).toContain(`connect-src 'self' http://127.0.0.1:26657 ${TOKEN_RESOURCE};`);
    expect(() => originOf('javascript:alert(1)')).toThrow();
  });

  it('allows Turnstile and inline styles on claim pages only', () => {
    const p = buildPolicies({ rpcUrl: 'https://rpc.example.com', keeperUrl: 'https://keeper.example.com' });
    expect(p.site).toContain("script-src 'self';");
    expect(p.site).toContain("style-src 'self';");
    expect(p.site).toContain("frame-src 'none'");
    expect(p.site).not.toContain(TURNSTILE_ORIGIN);
    expect(p.site).not.toContain('unsafe-inline');
    expect(p.claim).toContain(`script-src 'self' ${TURNSTILE_ORIGIN};`);
    expect(p.claim).toContain("style-src 'self' 'unsafe-inline';");
    expect(p.claim).toContain(`frame-src ${TURNSTILE_ORIGIN}`);
  });

  it('fills both policies, the claim rule detaching the site one first', () => {
    const out = applyCsp(HEADERS, POLICIES, 'enforce');
    expect(out).toMatch(/\/\*\n(?:.*\n)*? {2}Content-Security-Policy: default-src site\n/);
    expect(out).toMatch(/\/c\/\*\n {2}! Content-Security-Policy\n {2}Content-Security-Policy: default-src claim\n/);
    expect(out.indexOf('default-src site')).toBeLessThan(out.indexOf('! Content-Security-Policy'));
    const report = applyCsp(HEADERS, POLICIES, 'report-only');
    expect(report).toContain('  Content-Security-Policy-Report-Only: default-src site\n');
    expect(report).toContain('  ! Content-Security-Policy-Report-Only\n  Content-Security-Policy-Report-Only: default-src claim\n');
    expect(applyCsp(HEADERS, POLICIES, 'off')).not.toMatch(/^ +(! )?Content-Security-Policy/m);
    expect(() => applyCsp('/*\n', POLICIES, 'enforce')).toThrow();
    expect(cspMode(undefined)).toBe('enforce');
    expect(() => cspMode('nope')).toThrow();
  });

  it('keeps a policy on deployable builds', () => {
    expect(cspModeProblem('off', true)).toMatch(/COO_CSP=off/);
    expect(cspModeProblem('report-only', true)).toBeNull();
    expect(cspModeProblem('off', false)).toBeNull();
  });

  it('isolates every page from cross-origin openers, claim pages included', () => {
    const rules = parseRules(buildHeaders(HEADERS, { rpcUrl: 'https://rpc.example.com', keeperUrl: 'https://keeper.example.com', mode: 'enforce', includeSubDomains: false }));
    expect(rules.get('/*')).toContain('Cross-Origin-Opener-Policy: same-origin');
    // The claim pages' rule detaches only the site policy: the opener policy of /* still applies there.
    expect(rules.get('/c/*')!.some((l) => /Cross-Origin-Opener-Policy/.test(l))).toBe(false);
    expect(rules.get('/c/*')).toContain('! Content-Security-Policy');
    expect(rules.get('/*')).toContain('X-Frame-Options: DENY');
    expect(rules.get('/*')!.find((l) => l.startsWith('Content-Security-Policy: '))).toContain("frame-ancestors 'none'");
    // A template without it is refused, so a build never ships without it.
    expect(() => buildHeaders(HEADERS.replace(/^ *Cross-Origin-Opener-Policy: same-origin\n/m, ''), { rpcUrl: 'https://rpc.example.com', keeperUrl: 'https://keeper.example.com', mode: 'enforce', includeSubDomains: false })).toThrow(/Cross-Origin-Opener-Policy/);
  });

  it('adds includeSubDomains to HSTS only when asked', () => {
    expect(applyHsts(HEADERS, false)).toBe(HEADERS);
    expect(applyHsts(HEADERS, true)).toContain('  Strict-Transport-Security: max-age=31536000; includeSubDomains\n');
    expect(hstsIncludeSubDomains(undefined)).toBe(false);
    expect(hstsIncludeSubDomains('true')).toBe(true);
    expect(hstsIncludeSubDomains('0')).toBe(false);
    expect(() => hstsIncludeSubDomains('yes')).toThrow();
  });
});
