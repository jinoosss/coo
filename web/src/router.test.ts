import { describe, expect, it } from 'vitest';

import { campaignId, isClaimPath, match, needsFullLoad } from './router';

describe('router', () => {
  it('moves onto or off a claim page with a full page load (its policy allows Turnstile)', () => {
    expect(isClaimPath('/c/12')).toBe(true);
    expect(isClaimPath('/campaigns/12')).toBe(false);
    expect(needsFullLoad('/c/12', '/')).toBe(true);
    expect(needsFullLoad('/c/12', '/#mine')).toBe(true);
    expect(needsFullLoad('/c/12', '/campaigns/12/manage?tab=links')).toBe(true);
    expect(needsFullLoad('/c/12', '/c/13')).toBe(false);
    expect(needsFullLoad('/', '/new')).toBe(false);
    // A claim page opened from inside the app gets its own policy too.
    expect(needsFullLoad('/new', '/c/12')).toBe(true);
  });

  it('accepts a campaign id only in its plain decimal spelling', () => {
    expect(campaignId('1')).toBe('1');
    expect(campaignId('1234567890')).toBe('1234567890');
    expect(campaignId('18446744073709551615')).toBe('18446744073709551615');
    for (const bad of ['0', '01', '007', '0x1', '+1', '-1', ' 1', '1 ', '1e3', '1.0', '１', '', '18446744073709551616', '99999999999999999999']) {
      expect(campaignId(bad), JSON.stringify(bad)).toBeNull();
    }
    // Percent-encoded forms are decoded before the check, so they are refused too.
    const routes: [string, string][] = [
      ['/c/:id', '/c/%201'],
      ['/c/:id', '/c/%2B1'],
      ['/campaigns/:id/manage', '/campaigns/0x1/manage'],
      ['/campaigns/:id', '/campaigns/01'],
    ];
    for (const [pattern, path] of routes) {
      const m = match(pattern, path);
      expect(m, path).not.toBeNull();
      expect(campaignId(m!.id!), path).toBeNull();
    }
    expect(campaignId(match('/c/:id', '/c/42')!.id!)).toBe('42');
  });
});
