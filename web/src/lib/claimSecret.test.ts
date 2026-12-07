import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { claimSecretKey, forgetLinkSecret, linkSpent, takeLinkSecret } from './claimSecret';

const SECRET = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}

describe('the link secret of a claim page', () => {
  beforeEach(() => {
    vi.stubGlobal('sessionStorage', memory());
    vi.stubGlobal('location', { pathname: '/c/7', search: '', hash: `#k=${SECRET}` });
    vi.stubGlobal('history', { state: null, replaceState: () => {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the secret for the tab until the link is spent', () => {
    expect(takeLinkSecret('7')).toBe(SECRET);
    expect(sessionStorage.getItem(claimSecretKey('7'))).toBe(`#k=${SECRET}`);
    // A reload of the tab (no fragment any more) still finds it.
    vi.stubGlobal('location', { pathname: '/c/7', search: '', hash: '' });
    expect(takeLinkSecret('7')).toBe(SECRET);
    forgetLinkSecret('7');
    expect(sessionStorage.getItem(claimSecretKey('7'))).toBeNull();
    expect(takeLinkSecret('7')).toBeNull();
  });

  it('counts a link spent once claimed, revoked or used up', () => {
    const fixed = { mode: 'fixed' as const, status: 'active' as const, claimed: 0, maxClaims: 10 };
    const shared = { ...fixed, mode: 'shared' as const };
    const open = { claimed: false, revoked: false };
    expect(linkSpent({ done: false, campaign: fixed, link: open })).toBe(false);
    expect(linkSpent({ done: true, campaign: fixed, link: open })).toBe(true);
    expect(linkSpent({ done: false, campaign: fixed, link: { ...open, claimed: true } })).toBe(true);
    expect(linkSpent({ done: false, campaign: fixed, link: { ...open, revoked: true } })).toBe(true);
    expect(linkSpent({ done: false, campaign: { ...fixed, status: 'closed' }, link: open })).toBe(true);
    // Paused or past its end date: the creator may still resume or extend it.
    expect(linkSpent({ done: false, campaign: { ...fixed, status: 'paused' }, link: open })).toBe(false);
    expect(linkSpent({ done: false, campaign: { ...fixed, status: 'expired' }, link: open })).toBe(false);
    // A shared QR: spent when every claim is taken (its link records claims per address, not one).
    expect(linkSpent({ done: false, campaign: { ...shared, claimed: 3 }, link: { ...open, claimed: true } })).toBe(false);
    expect(linkSpent({ done: false, campaign: { ...shared, claimed: 10 }, link: open })).toBe(true);
    expect(linkSpent({ done: false, campaign: shared, link: { ...open, revoked: true } })).toBe(true);
    // Not read yet (or not found): kept.
    expect(linkSpent({ done: false, campaign: null, link: null })).toBe(false);
    expect(linkSpent({ done: false, campaign: fixed, link: null })).toBe(false);
  });
});
