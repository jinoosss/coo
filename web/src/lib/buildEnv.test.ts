import { describe, expect, it } from 'vitest';

import { allowDevDefaults, buildEnvProblems, buildEnvWarnings, isPreviewBuild, missingBuildVars, siteUrlBase } from './buildEnv';

const prod = {
  VITE_CHAIN_ID: 'test11',
  VITE_RPC_URL: 'https://rpc.example',
  VITE_KEEPER_URL: 'https://keeper.example',
  VITE_REALM: 'gno.land/r/x/coo',
};

describe('build env', () => {
  it('accepts a complete production env', () => {
    expect(buildEnvProblems(prod, false)).toEqual([]);
    expect(buildEnvProblems({ ...prod, VITE_SITE_ORIGIN: 'https://coo.example' }, false)).toEqual([]);
  });

  it('refuses missing or empty variables unless dev defaults are allowed', () => {
    const p = buildEnvProblems({ ...prod, VITE_RPC_URL: undefined, VITE_KEEPER_URL: '' }, false);
    expect(p).toHaveLength(1);
    expect(p[0]).toContain('VITE_RPC_URL, VITE_KEEPER_URL');
    // The realm has a canonical default.
    expect(buildEnvProblems({ ...prod, VITE_REALM: undefined }, false)).toEqual([]);
    expect(buildEnvProblems({}, true)).toEqual([]);
  });

  it('refuses dev wallets off the dev chain, even with dev defaults allowed', () => {
    expect(buildEnvProblems({ ...prod, VITE_DEV_WALLET: 'true' }, true)).toHaveLength(1);
    expect(buildEnvProblems({ VITE_DEV_WALLET: 'true' }, true)).toEqual([]); // chain defaults to dev
    expect(buildEnvProblems({ ...prod, VITE_CHAIN_ID: 'dev', VITE_DEV_WALLET: 'true' }, false)).toEqual([]);
    expect(buildEnvProblems({ ...prod, VITE_DEV_WALLET: 'false' }, false)).toEqual([]);
  });

  it('checks the gas price limit, and warns when a deployable build has none', () => {
    expect(buildEnvProblems({ ...prod, VITE_MAX_GAS_PRICE: '2.5' }, false)).toEqual([]);
    for (const bad of ['0', 'abc', '-1', '1.1234567']) expect(buildEnvProblems({ ...prod, VITE_MAX_GAS_PRICE: bad }, false), bad).toHaveLength(1);
    expect(buildEnvWarnings(prod)).toHaveLength(1);
    expect(buildEnvWarnings({ ...prod, VITE_MAX_GAS_PRICE: '3' })).toEqual([]);
  });

  it('wants VITE_SITE_ORIGIN to be a bare origin', () => {
    expect(buildEnvProblems({ ...prod, VITE_SITE_ORIGIN: 'https://coo.example/' }, false)).toEqual([]);
    for (const bad of ['coo.example', 'https://coo.example/app', 'ftp://coo.example', 'https://coo.example?x=1']) {
      expect(buildEnvProblems({ ...prod, VITE_SITE_ORIGIN: bad }, false), bad).toHaveLength(1);
    }
  });

  it('makes link-preview images absolute from the site origin', () => {
    expect(siteUrlBase({ VITE_SITE_ORIGIN: 'https://coo.example' })).toBe('https://coo.example');
    expect(siteUrlBase({ VITE_SITE_ORIGIN: 'https://coo.example', VITE_SITE_URL: 'https://www.coo.example/' })).toBe('https://www.coo.example');
    expect(siteUrlBase({})).toBe('');
  });

  it('reads the opt-in', () => {
    expect(allowDevDefaults('1')).toBe(true);
    expect(allowDevDefaults('true')).toBe(true);
    expect(allowDevDefaults(undefined)).toBe(false);
    expect(allowDevDefaults('0')).toBe(false);
  });

  it('lists missing variables', () => {
    expect(missingBuildVars(prod)).toEqual([]);
    expect(missingBuildVars({ VITE_CHAIN_ID: 'x', VITE_RPC_URL: ' ' })).toEqual(['VITE_RPC_URL', 'VITE_KEEPER_URL']);
  });

  it('tells Workers Builds previews from production builds', () => {
    expect(isPreviewBuild({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'fix/web' })).toBe(true);
    expect(isPreviewBuild({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'chain/dev' })).toBe(false);
    expect(isPreviewBuild({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main' })).toBe(true); // main only builds previews
    expect(isPreviewBuild({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'release', COO_PRODUCTION_BRANCH: 'release' })).toBe(false);
    expect(isPreviewBuild({ WORKERS_CI: '1' })).toBe(false);
    expect(isPreviewBuild({ WORKERS_CI_BRANCH: 'fix/web' })).toBe(false); // not on Workers Builds
  });
});
