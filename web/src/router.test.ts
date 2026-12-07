import { describe, expect, it } from 'vitest';

import { isClaimPath, needsFullLoad } from './router';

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
});
