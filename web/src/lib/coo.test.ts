import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { base64urlnopad } from '@scure/base';

import { utf8Encode } from './bytes';
import {
  claimFees,
  claimMessage,
  cooCalls,
  createCost,
  createDeposit,
  addLinksGas,
  CALL_GAS,
  createGas,
  formatGnot,
  generateLinkKey,
  linkUrl,
  linksPerTx,
  LINKS_PER_TX,
  parseGnot,
  parseLinkFragment,
  serviceFee,
  storagePerLink,
  topUpDeposit,
  topUpGas,
  parseTxNumber,
  realmSpender,
  seedToPubKey,
  signClaim,
  verifyClaim,
} from './coo';
import { describeError, ChainError, isCardLenChanged, isClaimFeeChanged } from './errors';
import { isValidAddress, normalizeAddress, packageAddress } from './keys';

// Realm filetest vectors (contracts/scripts/vectors): seed = sha256("coo-test-<name>").
const BOB = 'g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq';
const KEEPER = 'g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx';
const LINK1 = '2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811';
const SIG_LINK1_BOB_KEEPER =
  '92c78b74124fd24773d500cc2b58c317d9ca4f20336068b8806363189668eb8a7b2ca154ee11dac7c131344d43d382ac0140cfe8219d74bc8da3200f1d01a201';
const seed1 = base64urlnopad.encode(sha256(utf8Encode('coo-test-link1')));
const FOO = 'gno.land/r/demo/defi/foo20.FOO';

describe('link keys', () => {
  it('matches the realm vectors byte for byte', () => {
    expect(seedToPubKey(seed1)).toBe(LINK1);
    const msg = claimMessage('dev', 'gno.land/r/jinoosss/coo', '1', BOB, KEEPER);
    expect(msg).toBe(`coo:claim:v1|dev|gno.land/r/jinoosss/coo|1|${BOB}|${KEEPER}`);
    expect(signClaim(seed1, msg)).toBe(SIG_LINK1_BOB_KEEPER);
    expect(verifyClaim(LINK1, msg, SIG_LINK1_BOB_KEEPER)).toBe(true);
    expect(verifyClaim(LINK1, msg.replace(BOB, KEEPER), SIG_LINK1_BOB_KEEPER)).toBe(false);
  });

  it('round-trips through a link URL fragment', () => {
    const k = generateLinkKey();
    expect(k.seed).toHaveLength(43);
    expect(k.pubKey).toMatch(/^[0-9a-f]{64}$/);
    const url = new URL(linkUrl('https://coo.example/', '7', k.seed));
    expect(url.pathname).toBe('/c/7');
    const seed = parseLinkFragment(url.hash);
    expect(seed).toBe(k.seed);
    expect(seedToPubKey(seed!)).toBe(k.pubKey);
    // A wallet answer appended after the fragment does not spoil the secret.
    expect(parseLinkFragment(`${url.hash}?response=abc`)).toBe(k.seed);
  });

  it('rejects malformed fragments', () => {
    expect(parseLinkFragment('')).toBeNull();
    expect(parseLinkFragment('#k=abc')).toBeNull();
    expect(parseLinkFragment('#x=' + seed1)).toBeNull();
  });
});

describe('amounts', () => {
  it('parses and formats GNOT', () => {
    expect(parseGnot('1.5')).toBe(1_500_000n);
    expect(parseGnot('0.000001')).toBe(1n);
    expect(parseGnot('10')).toBe(10_000_000n);
    expect(() => parseGnot('1.0000001')).toThrow();
    expect(() => parseGnot('-1')).toThrow();
    expect(formatGnot(1_500_000n)).toBe('1.5');
    expect(formatGnot(12_345_000_000n)).toBe('12,345');
    expect(formatGnot(10n)).toBe('0.00001');
  });

  it('computes the campaign deposit', () => {
    const cfg = { campaignFee: 5n, linkFee: 10n };
    expect(serviceFee(cfg, 3)).toBe(35n);
    expect(serviceFee(cfg, 3, false)).toBe(30n);
    expect(createDeposit({ asset: 'ugnot', pot: 3_000_000n, maxClaims: 3, claimFee: 0n })).toEqual({ ugnot: 3_000_000n, token: 0n });
    expect(createDeposit({ asset: 'ugnot', pot: 3_000_000n, serviceFee: 35n, maxClaims: 3, claimFee: 0n })).toEqual({ ugnot: 3_000_035n, token: 0n });
    expect(createDeposit({ asset: FOO, pot: 1000n, serviceFee: 35n, maxClaims: 3, claimFee: 0n })).toEqual({ ugnot: 35n, token: 1000n });
    expect(topUpDeposit({ asset: FOO, claimFee: 0n }, 2, 500n, 20n)).toEqual({ ugnot: 20n, token: 500n });
    expect(storagePerLink(400)).toBe(83_000n);
  });

  it('splits the cost of creating into gifts, service fee, claim fees, link registration and fee per link', () => {
    // 10 × 1 GNOT with the default 0.05 GNOT claim fee, no service fee and no cards.
    const plain = { campaignFee: 0n, linkFee: 0n, claimFee: 50_000n, cardLen: 0 };
    expect(createCost(plain, { asset: 'ugnot', pot: 10_000_000n, maxClaims: 10, links: 10 })).toEqual({
      gifts: 10_000_000n,
      serviceFee: 0n,
      claimFees: 500_000n,
      feePerLink: 50_000n,
      linkRegistration: 10n * 43_000n,
      total: { ugnot: 10_500_000n, token: 0n },
      estimate: { ugnot: 10_930_000n, token: 0n },
    });
    // The service fee (campaign fee once, link fee per gift) apart from the refundable claim fees.
    const fees = { campaignFee: 1_000_000n, linkFee: 10_000n, claimFee: 50_000n, cardLen: 400 };
    const c = createCost(fees, { asset: 'ugnot', pot: 3_000_000n, maxClaims: 3, links: 3 });
    expect(c).toMatchObject({ serviceFee: 1_000_000n + 3n * 10_000n, claimFees: 3n * 50_000n, feePerLink: 60_000n });
    expect(c.total.ugnot).toBe(c.gifts + c.serviceFee + c.claimFees);
    // The total is exactly what CreateCampaign attaches.
    expect(c.total).toEqual(createDeposit({ asset: 'ugnot', pot: 3_000_000n, serviceFee: serviceFee(fees, 3), maxClaims: 3, claimFee: 50_000n }));
    // Registering a link stores its card and key: (400 + 430) × 100 ugnot each, an estimate added to the total.
    expect(c.linkRegistration).toBe(3n * 83_000n);
    expect(c.estimate).toEqual({ ugnot: c.total.ugnot + 249_000n, token: 0n });
    // A shared QR registers one link, whatever its number of claims.
    const qr = createCost(fees, { asset: 'ugnot', pot: 100_000_000n, maxClaims: 100, links: 1 });
    expect(qr.linkRegistration).toBe(83_000n);
    expect(qr.claimFees).toBe(5_000_000n);
    // A token's gifts stay apart from the GNOT fees and the registration estimate.
    const t = createCost(fees, { asset: FOO, pot: 1_000n, maxClaims: 3, links: 3 });
    expect(t.total).toEqual({ ugnot: t.serviceFee + t.claimFees, token: 1_000n });
    expect(t.estimate).toEqual({ ugnot: t.serviceFee + t.claimFees + t.linkRegistration, token: 1_000n });
    expect(t.gifts).toBe(1_000n);
    // Exact for large numbers.
    const big = createCost({ campaignFee: 0n, linkFee: 1n, claimFee: 1_000_000n, cardLen: 4096 }, { asset: 'ugnot', pot: 10n ** 20n + 1n, maxClaims: 10_000, links: 10_000 });
    expect(big.total.ugnot).toBe(10n ** 20n + 1n + 10_000n * 1_000_001n);
    expect(big.linkRegistration).toBe(10_000n * 452_600n);
    expect(big.estimate.ugnot).toBe(big.total.ugnot + 4_526_000_000n);
  });

  it('deposits the claim fee of every gift in ugnot', () => {
    expect(claimFees(50_000n, 3)).toBe(150_000n);
    expect(claimFees(50_000n, 0)).toBe(0n);
    // GNOT gifts: pot + service fee + claim fees, all attached.
    expect(createDeposit({ asset: 'ugnot', pot: 3_000_000n, serviceFee: 35n, maxClaims: 3, claimFee: 50_000n })).toEqual({ ugnot: 3_150_035n, token: 0n });
    // Token gifts: the pot is pulled in tokens, the claim fees are still ugnot.
    expect(createDeposit({ asset: FOO, pot: 1000n, serviceFee: 35n, maxClaims: 3, claimFee: 50_000n })).toEqual({ ugnot: 150_035n, token: 1000n });
    // TopUp uses the campaign's own claim fee (fixed at creation).
    expect(topUpDeposit({ asset: 'ugnot', claimFee: 50_000n }, 2, 500n, 20n)).toEqual({ ugnot: 100_520n, token: 0n });
    expect(topUpDeposit({ asset: FOO, claimFee: 50_000n }, 2, 500n, 20n)).toEqual({ ugnot: 100_020n, token: 500n });
    const calls = cooCalls.topUp('r', 'g1coo', { id: '4', asset: 'ugnot', claimFee: 50_000n }, 2, 500n, 20n);
    expect(calls).toEqual([{ pkgPath: 'r', func: 'TopUp', args: ['4', '2', '500'], send: '100520ugnot' }]);
  });

  it('builds Approve + CreateCampaign for GRC20 and omits send when nothing is due', () => {
    const p = { title: 't', asset: FOO, mode: 'sealed' as const, pot: 1000n, maxClaims: 3, claimEnd: 9, cardLen: 400, claimFee: 0n };
    const calls = cooCalls.createCampaign('gno.land/r/jinoosss/coo', 'g1coo', p);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({ pkgPath: 'gno.land/r/demo/defi/foo20', func: 'Approve', args: ['g1coo', '1000'] });
    // The last arguments are the card size and the claim fee the creator was quoted (expectedCardLen, expectedClaimFee).
    expect(calls[1]!.args).toEqual(['t', FOO, 'sealed', '1000', '3', '9', '', '', '400', '0']);
    expect(calls[1]!.send).toBeUndefined();
    const native = cooCalls.createCampaign('r', 'g1coo', { ...p, asset: 'ugnot', mode: 'shared', gatekeeper: 'g1gk', options: 'pin', cardLen: 0 });
    expect(native).toHaveLength(1);
    expect(native[0]!.send).toBe('1000ugnot');
    expect(native[0]!.args.slice(-4)).toEqual(['g1gk', 'pin', '0', '0']);
    // A claim fee is attached for every gift, a GRC20 pot or not.
    const withFee = cooCalls.createCampaign('r', 'g1coo', { ...p, claimFee: 50_000n });
    expect(withFee[1]!.args.at(-1)).toBe('50000');
    expect(withFee[1]!.send).toBe('150000ugnot');
  });

  it('falls back to gas limits above what gnodev measured for each transaction', () => {
    // Measured with .app/simulate (gno 71169cb6e): the fallback must stay above each, with headroom.
    const above = (limit: number, measured: number) => expect(limit).toBeGreaterThan(measured * 1.3);
    above(createGas({ asset: 'ugnot', mode: 'fixed' }), 15_434_079);
    above(createGas({ asset: FOO, mode: 'fixed' }), 23_375_946);
    // A shared campaign stores no claim slots: one CreateCampaign of any size, its claimant sets on top.
    expect(createGas({ asset: 'ugnot', mode: 'shared' })).toBeGreaterThanOrEqual(40_000_000);
    const fixed = { asset: 'ugnot', maxClaims: 400, linkCount: 400, claimed: 0 };
    above(topUpGas(fixed, 100), 13_162_913);
    // A re-shard of 400 links measured 32.0M (then at the 500-gift threshold).
    above(topUpGas({ ...fixed, maxClaims: 2048 }, 1), 31_997_982);
    expect(topUpGas({ ...fixed, maxClaims: 600 }, 100)).toBe(topUpGas({ ...fixed, maxClaims: 1000 }, 100)); // no threshold crossed
    expect(topUpGas({ ...fixed, maxClaims: 128 }, 1)).toBeGreaterThan(topUpGas({ ...fixed, maxClaims: 129 }, 1)); // 128 -> 129 re-shards
    expect(topUpGas({ ...fixed, maxClaims: 2048 }, 1)).toBeGreaterThan(topUpGas({ ...fixed, maxClaims: 2049 }, 1)); // 2048 -> 2049 re-shards
    above(addLinksGas(1, 852), 16_586_715);
    above(addLinksGas(200, 852), 307_462_009);
    above(addLinksGas(100, 852), 377_097_936); // with the card check, deepest shards
    above(CALL_GAS, 19_017_469);
  });

  it('registers as many links per transaction as fit the gas cap with a margin', () => {
    const fits = (n: number, cardLen: number, cap: number) => Math.ceil(addLinksGas(n, cardLen) * 1.25) + 2_000_000 <= cap;
    expect(linksPerTx(400, 1_500_000_000)).toBe(LINKS_PER_TX);
    expect(linksPerTx(0, 1_500_000_000)).toBe(LINKS_PER_TX);
    // The longest cards fit fewer links per transaction.
    const big = linksPerTx(4096, 1_500_000_000);
    expect(big).toBeLessThan(LINKS_PER_TX);
    expect(fits(big, 4096, 1_500_000_000)).toBe(true);
    expect(fits(big + 1, 4096, 1_500_000_000)).toBe(false);
    // A small cap: fewer links, never none.
    expect(linksPerTx(400, 200_000_000)).toBeLessThan(LINKS_PER_TX);
    expect(linksPerTx(4096, 10_000_000)).toBe(1);
  });
});

describe('misc', () => {
  it('parses tx results', () => {
    expect(parseTxNumber('(5 uint64)\n\n')).toBe('5');
    expect(parseTxNumber('(1000000 int64)')).toBe('1000000');
    expect(parseTxNumber(undefined)).toBeNull();
    expect(parseTxNumber('(true bool)\n\n(7 uint64)\n\n')).toBe('7');
  });

  it('validates addresses', () => {
    expect(isValidAddress(BOB)).toBe(true);
    expect(isValidAddress(BOB.slice(0, -1) + 'p')).toBe(false);
    expect(isValidAddress('cosmos1xyz')).toBe(false);
    // The realm takes lowercase only.
    expect(isValidAddress(BOB.toUpperCase())).toBe(false);
    expect(isValidAddress('G' + BOB.slice(1))).toBe(false);
    expect(normalizeAddress(` ${BOB.toUpperCase()} `)).toBe(BOB);
    expect(normalizeAddress('G' + BOB.slice(1))).toBeNull();
    expect(normalizeAddress(BOB)).toBe(BOB);
  });

  it('derives a realm address from its package path', () => {
    // As the realm reports it (ConfigJSON "address") for its own path.
    expect(packageAddress('gno.land/r/jinoosss/coo')).toBe('g13s4q7t4yuwz0c4usv2746j9f7chdcl9rkedgqv');
    expect(realmSpender('gno.land/r/jinoosss/coo', 'g13s4q7t4yuwz0c4usv2746j9f7chdcl9rkedgqv')).toBe('g13s4q7t4yuwz0c4usv2746j9f7chdcl9rkedgqv');
    expect(() => realmSpender('gno.land/r/jinoosss/coo', BOB)).toThrow();
  });

  it('describes realm errors', () => {
    const e = new ChainError('Transaction failed', { log: 'VM panic: coo: already_claimed: link was already claimed\nstack' });
    expect(describeError(e)).toBe('This link was already claimed. (link was already claimed)');
    expect(describeError(new Error('plain'))).toBe('plain');
    // The card size changed after the creator was quoted (simulation or chain).
    const card = new ChainError('VM panic: coo: invalid_argument: card length changed: the realm now uses 400 chars per card, not 852', { log: '' });
    expect(describeError(card)).toBe(
      'Message cards on this realm are now 400 characters, not the 852 this form was quoted, so the campaign was not created. Check the new deposit and message limit, then create again.',
    );
    expect(isCardLenChanged(card)).toBe(true);
    expect(isCardLenChanged(e)).toBe(false);
    // The claim fee changed after the creator was quoted.
    const fee = new ChainError('VM panic: coo: invalid_argument: claim fee changed: the realm now takes 50000ugnot per claim, not 0', { log: '' });
    expect(describeError(fee)).toBe(
      'The claim fee on this realm is now 0.05 GNOT per gift, not the 0 GNOT this form was quoted, so the campaign was not created. Check the new deposit, then create again.',
    );
    expect(isClaimFeeChanged(fee)).toBe(true);
    expect(isClaimFeeChanged(card)).toBe(false);
    expect(isCardLenChanged(fee)).toBe(false);
    // A card size outside what the realm accepts.
    const range = new ChainError('Transaction failed', { log: 'VM panic: coo: invalid_argument: card length must be 0 or 40..4096\nstack' });
    expect(describeError(range)).toBe('The realm accepts message cards that are off (0) or 40–4096 characters long only, so it refused this one. Nothing was changed.');
    expect(isCardLenChanged(range)).toBe(false);
  });
});
