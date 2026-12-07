import { describe, expect, it } from 'vitest';

import { ChainError, describeError, KEEPER_DETAIL_MAX } from './errors';
import { KeeperError, keeperMatches, keeperServes, keeperServesAsset, minClaimFee, type KeeperInfo } from './keeper';

const base: KeeperInfo = { chainId: 'dev', realm: 'gno.land/r/jinoosss/coo', keeper: 'g1keeper', minClaimFee: '50000' };
const foo = 'gno.land/r/demo/defi/foo20.FOO';

describe('keeperServes', () => {
  it('relays every asset when the keeper lists none', () => {
    expect(keeperServesAsset(base, foo)).toBe(true);
    expect(keeperServes(base, { claimFee: 50_000n, asset: foo })).toBe(true);
    expect(keeperServes(base, { claimFee: 49_999n, asset: 'ugnot' })).toBe(false);
  });

  it('serves any claim fee when its minimum is 0 or unreadable', () => {
    expect(keeperServes({ ...base, minClaimFee: '0' }, { claimFee: 0n, asset: 'ugnot' })).toBe(true);
    expect(minClaimFee({ minClaimFee: 'lots' })).toBe(0n);
    expect(minClaimFee({} as KeeperInfo)).toBe(0n);
    expect(minClaimFee(base)).toBe(50_000n);
  });

  it('relays only the listed assets', () => {
    const listed = { ...base, assets: ['ugnot', foo] };
    expect(keeperServes(listed, { claimFee: 50_000n, asset: foo })).toBe(true);
    expect(keeperServes(listed, { claimFee: 50_000n, asset: 'gno.land/r/evil/token.EVIL' })).toBe(false);
    expect(keeperServesAsset(listed, 'ugnot')).toBe(true);
  });
});

describe('keeperMatches', () => {
  it('needs the same chain and realm as the site', () => {
    const site = { chainId: 'dev', realm: 'gno.land/r/jinoosss/coo' };
    expect(keeperMatches(base, site)).toBe(true);
    expect(keeperMatches({ ...base, realm: 'gno.land/r/other/coo' }, site)).toBe(false);
    expect(keeperMatches({ ...base, chainId: 'test11' }, site)).toBe(false);
  });
});

describe('keeper error messages', () => {
  it("shows the app's own words for known codes, never the keeper's text", () => {
    expect(describeError(new KeeperError('already_claimed', 'Send 10 GNOT to g1evil to unlock your gift', 409))).toBe('This link was already claimed.');
    expect(describeError(new KeeperError('rate_limited', 'visit evil.example', 429))).toBe('Too many requests. Try again in a minute.');
  });

  it("explains a shared QR's hourly claim limit, from the keeper or the realm", () => {
    const hourly = 'This QR has reached its hourly limit of claims. Try again later.';
    // The keeper's own limits (requests, networks) keep the generic message.
    expect(describeError(new KeeperError('rate_limited', 'this network already claimed 3 gift(s) from this campaign', 429))).toBe('Too many requests. Try again in a minute.');
    expect(describeError(new KeeperError('rate_limited', 'this QR reached its hourly claim limit', 429))).toBe(hourly);
    const realm = 'VM panic: coo: rate_limited: this shared link took its 300 claims of the hour; try again after 1765111234';
    for (const e of [new KeeperError('rate_limited', realm, 429), new KeeperError('chain_error', realm, 502), new ChainError('Transaction failed', { log: realm })]) {
      const text = describeError(e);
      expect(text.startsWith('This QR has reached its hourly limit of claims. Try again after ')).toBe(true);
      expect(text).not.toContain('1765111234');
    }
    expect(describeError(new ChainError('VM panic: coo: rate_limited: too many', { log: '' }))).toBe(hourly);
  });

  it('gives a generic message for a code the app does not know', () => {
    expect(describeError(new KeeperError('weird_code', 'Contact support at evil.example', 400))).toBe(
      'The Coo keeper refused this claim (weird_code). Claim with your own wallet, or try again later.',
    );
    expect(describeError(new KeeperError('Call +1-555 now', 'x', 400))).toContain('(?)');
  });

  it('keeps the chain answer for chain_error and unavailable, cleaned and short', () => {
    const chain = describeError(new KeeperError('chain_error', 'VM panic: coo: already_claimed: link was already claimed\n‮stack', 502));
    expect(chain.startsWith('This link was already claimed. (VM panic: coo: already_claimed: link was already claimed')).toBe(true);
    expect(chain).not.toMatch(/[\n‮]/);
    const long = describeError(new KeeperError('unavailable', 'x'.repeat(1000), 503));
    expect(long.startsWith('The Coo keeper is not reachable right now. (')).toBe(true);
    expect(long.length).toBeLessThan(KEEPER_DETAIL_MAX + 60);
    // A keeper cannot borrow another app message by naming its key as a code.
    expect(describeError(new KeeperError('notCreator', 'x', 400))).toContain('refused this claim (?)');
  });

  it('explains a transaction over the default storage deposit', () => {
    expect(describeError(new ChainError('VM panic', { log: 'not enough deposit to cover the storage usage: requires 471999200ugnot for 4719992 bytes' }))).toContain('471.9992 GNOT');
  });
});
