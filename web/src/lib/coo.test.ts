import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { base64urlnopad } from '@scure/base';

import { utf8Encode } from './bytes';
import {
  claimMessage,
  cooCalls,
  createDeposit,
  addLinksGas,
  CALL_GAS,
  createGas,
  formatGnot,
  generateLinkKey,
  linkUrl,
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
import { describeError, ChainError, isCardLenChanged } from './errors';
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
    expect(createDeposit({ asset: 'ugnot', pot: 3_000_000n })).toEqual({ ugnot: 3_000_000n, token: 0n });
    expect(createDeposit({ asset: 'ugnot', pot: 3_000_000n, serviceFee: 35n })).toEqual({ ugnot: 3_000_035n, token: 0n });
    expect(createDeposit({ asset: FOO, pot: 1000n, serviceFee: 35n })).toEqual({ ugnot: 35n, token: 1000n });
    expect(topUpDeposit({ asset: FOO }, 500n, 20n)).toEqual({ ugnot: 20n, token: 500n });
    expect(storagePerLink(852)).toBe(128_200n);
  });

  it('builds Approve + CreateCampaign for GRC20 and omits send when nothing is due', () => {
    const p = { title: 't', asset: FOO, mode: 'sealed' as const, pot: 1000n, maxClaims: 3, claimEnd: 9, cardLen: 852 };
    const calls = cooCalls.createCampaign('gno.land/r/jinoosss/coo', 'g1coo', p);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({ pkgPath: 'gno.land/r/demo/defi/foo20', func: 'Approve', args: ['g1coo', '1000'] });
    // The last argument is the card size the creator was quoted (expectedCardLen).
    expect(calls[1]!.args).toEqual(['t', FOO, 'sealed', '1000', '3', '9', '', '', '852']);
    expect(calls[1]!.send).toBeUndefined();
    const native = cooCalls.createCampaign('r', 'g1coo', { ...p, asset: 'ugnot', mode: 'shared', gatekeeper: 'g1gk', options: 'pin', cardLen: 0 });
    expect(native).toHaveLength(1);
    expect(native[0]!.send).toBe('1000ugnot');
    expect(native[0]!.args.slice(-3)).toEqual(['g1gk', 'pin', '0']);
  });

  it('falls back to gas limits above what gnodev measured for each transaction', () => {
    const shared = (maxClaims: number) => createGas({ asset: 'ugnot', mode: 'shared', maxClaims, cardLen: 852 });
    // Measured with .app/simulate (gno 71169cb6e): the fallback must stay above each, with headroom.
    const above = (limit: number, measured: number) => expect(limit).toBeGreaterThan(measured * 1.3);
    above(createGas({ asset: 'ugnot', mode: 'fixed', maxClaims: 10_000, cardLen: 852 }), 15_434_079);
    above(createGas({ asset: FOO, mode: 'fixed', maxClaims: 400, cardLen: 852 }), 23_375_946);
    above(shared(100), 33_262_449);
    above(shared(400), 50_248_349);
    above(shared(1000), 96_672_144);
    above(shared(5000), 388_875_055);
    const fixed = { asset: 'ugnot', mode: 'fixed' as const, maxClaims: 400, cardLen: 852, linkCount: 400, claimed: 0 };
    above(topUpGas(fixed, 100), 13_162_913);
    // A re-shard of 400 links measured 32.0M (then at the 500-gift threshold).
    above(topUpGas({ ...fixed, maxClaims: 2048 }, 1), 31_997_982);
    expect(topUpGas({ ...fixed, maxClaims: 600 }, 100)).toBe(topUpGas({ ...fixed, maxClaims: 1000 }, 100)); // no threshold crossed
    expect(topUpGas({ ...fixed, maxClaims: 128 }, 1)).toBeGreaterThan(topUpGas({ ...fixed, maxClaims: 129 }, 1)); // 128 -> 129 re-shards
    expect(topUpGas({ ...fixed, maxClaims: 2048 }, 1)).toBeGreaterThan(topUpGas({ ...fixed, maxClaims: 2049 }, 1)); // 2048 -> 2049 re-shards
    const sharedC = { ...fixed, mode: 'shared' as const, linkCount: 1 };
    above(topUpGas(sharedC, 100), 26_947_472);
    above(topUpGas(sharedC, 200), 37_525_207);
    above(addLinksGas(1, 852), 16_586_715);
    above(addLinksGas(200, 852), 307_462_009);
    above(addLinksGas(100, 852), 377_097_936); // with the card check, deepest shards
    above(CALL_GAS, 19_017_469);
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
    // As the chain reports it (ConfigJSON) for this path on dev.gnoswap.
    expect(packageAddress('gno.land/r/jinoosss/rc2/coo')).toBe('g17mkmjef20hsuswr8csxum04gvandl5snvd5g60');
    expect(realmSpender('gno.land/r/jinoosss/rc2/coo', 'g17mkmjef20hsuswr8csxum04gvandl5snvd5g60')).toBe('g17mkmjef20hsuswr8csxum04gvandl5snvd5g60');
    expect(() => realmSpender('gno.land/r/jinoosss/rc2/coo', BOB)).toThrow();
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
  });
});
