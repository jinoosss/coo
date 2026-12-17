import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { formatUnits, parseUnits, tokenRealm } from './amount';
import { claimMessage, seedToPubKey, signClaim, verifyClaim } from './coo';
import { campaignMasterMessage, canonicalMasterFromSignature, deriveLink, isDerivedBy, keyNonce, keyNonceOption, keyScheme, linkPin, linkSecret, masterForVersion, masterFromSignature, masterMessage, newKeyNonce, signingSeed } from './linkKeys';
import { openSeal, sealAmount, sealCommit } from './seal';
import { challengeCData, leadingZeroBits, powOk, solvePow } from './pow';
import { toHex } from './bytes';
import { MnemonicSigner } from './mnemonicSigner';
import { randomSplit, randomTopUpMinPot } from './split';

const BOB = 'g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq';
const REALM = 'gno.land/r/jinoosss/coo';
const accounts = JSON.parse(readFileSync(new URL('../../../config/dev-accounts.json', import.meta.url), 'utf8')) as {
  accounts: Record<string, { address: string; mnemonic: string }>;
};

describe('amounts', () => {
  it('parses and formats any decimals', () => {
    expect(parseUnits('1.5', 6)).toBe(1_500_000n);
    expect(parseUnits('12', 0)).toBe(12n);
    expect(() => parseUnits('1.5', 0)).toThrow();
    expect(parseUnits('0.0001', 4)).toBe(1n);
    expect(formatUnits(12_345n, 4)).toBe('1.2345');
    expect(formatUnits(7n, 0)).toBe('7');
    expect(tokenRealm('gno.land/r/demo/defi/foo20.FOO')).toBe('gno.land/r/demo/defi/foo20');
    expect(() => tokenRealm('gno.land/r/demo/defi/foo20')).toThrow();
  });
});

describe('random split', () => {
  it('sums exactly, every amount positive', () => {
    for (const [total, n] of [
      [1000n, 3],
      [5n, 5],
      [1_000_000n, 200],
      [7n, 1],
    ] as const) {
      const parts = randomSplit(total, n);
      expect(parts).toHaveLength(n);
      expect(parts.reduce((a, b) => a + b, 0n)).toBe(total);
      expect(parts.every((p) => p >= 1n)).toBe(true);
    }
    expect(() => randomSplit(2n, 3)).toThrow();
  });
});

describe('proof of work', () => {
  it('matches the Go keeper', async () => {
    const ch = '7.1800000000.12.00112233445566778899aabb.0123456789abcdef0123456789abcdef';
    // keeper: SolvePow(ch, bob, 12) == "2565"
    expect(await solvePow(ch, BOB, 12)).toBe('2565');
    expect(powOk(ch, BOB, '2565', 12)).toBe(true);
    expect(powOk(ch, BOB.replace('q', 'p'), '2565', 12)).toBe(false);
    expect(leadingZeroBits(new Uint8Array([0, 0x0f]))).toBe(12);
  });

  it('binds the human check to the challenge (Turnstile cData = hex sha256 of the challenge)', () => {
    const ch = '7.1800000000.12.00112233445566778899aabb.0123456789abcdef0123456789abcdef';
    expect(challengeCData(ch)).toBe('1267495a2b516f9d847486441e55c27f3ae18b08ee7051e58ac7c05708349b81');
    expect(challengeCData(ch)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('deterministic link keys', () => {
  it('derives the same links from the same wallet signature', async () => {
    const alice = await MnemonicSigner.fromMnemonic('alice', accounts.accounts.alice!.mnemonic, 'dev', 'http://127.0.0.1:1');
    const msg = masterMessage('dev', REALM, alice.address, 'http://localhost:5175');
    const s1 = await alice.signArbitrary(msg);
    const s2 = await alice.signArbitrary(msg);
    expect(s1.signature).toBe(s2.signature); // RFC 6979
    const master = masterFromSignature(s1.signature);
    const a = await deriveLink(master, '5', 0, false);
    const b = await deriveLink(master, '5', 1, false);
    const other = await deriveLink(master, '6', 0, false);
    expect(a.seed).toBe(linkSecret(master, '5', 0));
    expect(new Set([a.pubKey, b.pubKey, other.pubKey]).size).toBe(3);
    expect(a.pubKey).toBe(seedToPubKey(a.seed));
    // Golden value: changing the scheme would orphan existing links.
    expect(a.pubKey).toMatchSnapshot();
  });

  it('campaigns with a key nonce sign a message of their own', async () => {
    const alice = await MnemonicSigner.fromMnemonic('alice', accounts.accounts.alice!.mnemonic, 'dev', 'http://127.0.0.1:1');
    const nonce = newKeyNonce();
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(newKeyNonce()).not.toBe(nonce);
    const options = `pin,${keyNonceOption(nonce)}`;
    expect(options.length).toBeLessThanOrEqual(64); // MaxOptionsLength
    expect(options).toMatch(/^[a-z0-9,=-]+$/); // the realm's option charset
    expect(keyNonce(options)).toBe(nonce);
    expect(keyNonce('pin')).toBeNull();
    expect(keyNonce('k2=xyz')).toBeNull();
    expect(() => keyNonceOption('ABC')).toThrow();

    const origin = 'http://localhost:5175';
    const v1 = masterFromSignature((await alice.signArbitrary(masterMessage('dev', REALM, alice.address, origin))).signature);
    const msg5 = campaignMasterMessage('dev', REALM, alice.address, origin, '5', nonce);
    expect(msg5).toContain('campaign: 5');
    expect(msg5).toContain(`nonce: ${nonce}`);
    const m5 = masterFromSignature((await alice.signArbitrary(msg5)).signature);
    const m5again = masterFromSignature((await alice.signArbitrary(msg5)).signature);
    const m6 = masterFromSignature((await alice.signArbitrary(campaignMasterMessage('dev', REALM, alice.address, origin, '6', nonce))).signature);
    expect(m5again).toEqual(m5); // recoverable: same message, same signature
    expect(linkSecret(m5, '5', 0)).not.toBe(linkSecret(v1, '5', 0));
    expect(m6).not.toEqual(m5);
  });

  it('keeps v1 and v2 derivations exactly as before, and pins v3 (links stay recoverable)', async () => {
    const alice = await MnemonicSigner.fromMnemonic('alice', accounts.accounts.alice!.mnemonic, 'dev', 'http://127.0.0.1:1');
    const origin = 'https://coo.example';
    const nonce = 'ab'.repeat(16);
    // Golden values recorded before link-key v3 existed.
    const v1 = masterFromSignature((await alice.signArbitrary(masterMessage('dev', REALM, alice.address, origin))).signature);
    expect(toHex(v1)).toBe('0b7e852076d1aab147e001c2132833a689b905ce6fc0e33b0e65bdc5d015826b');
    expect((await deriveLink(v1, '5', 0, false)).pubKey).toBe('e195279d76c10235cb04c9df0a54edbc8217fb76824f400b34b80e3d57c3686a');
    const v2 = masterFromSignature((await alice.signArbitrary(campaignMasterMessage('dev', REALM, alice.address, origin, '5', nonce))).signature);
    expect(toHex(v2)).toBe('ea4f334ea0652b90a33ea52ac6f8122c358b27fe8f714a240da1ba45f9760ef6');
    expect((await deriveLink(v2, '5', 0, false)).pubKey).toBe('c8b45ae78679b9f917270685a344d8bed6a33973ae73c4876de533f70a95f1ab');
    expect(linkPin(v2, '5', 0)).toBe('134312');
    // The version dispatch keeps them too.
    const sig2 = (await alice.signArbitrary(campaignMasterMessage('dev', REALM, alice.address, origin, '5', nonce))).signature;
    expect(masterForVersion(2, sig2)).toEqual(v2);
    expect(masterForVersion(3, sig2)).toEqual(canonicalMasterFromSignature(sig2));
    expect(masterForVersion(3, sig2)).not.toEqual(v2);
    // v3 golden values: changing the scheme would orphan the links of new campaigns.
    const v3 = canonicalMasterFromSignature((await alice.signArbitrary(campaignMasterMessage('dev', REALM, alice.address, origin, '5', nonce, 3))).signature);
    expect(toHex(v3)).toBe('9cf23dcdf820fd916787b06d20eb1714cdf6d19694eba7c11db8968c9f783bfc');
    expect((await deriveLink(v3, '5', 0, false)).pubKey).toBe('db3f49644cfcd24750e071ed0b29ac04fd1abfe9cc86c4c7eb6e4f83eb6f7a55');
    // v4 golden values (sign-data format, purpose coo/link-keys, origin bound).
    const req4 = { data: campaignMasterMessage('dev', REALM, alice.address, origin, '5', nonce, 4), purpose: 'coo/link-keys', origin };
    const sig4 = (await alice.signData(req4)).signature;
    const v4 = canonicalMasterFromSignature(sig4, 4);
    expect(masterForVersion(4, sig4)).toEqual(v4);
    expect(v4).not.toEqual(canonicalMasterFromSignature(sig4, 3)); // the label separates the versions
    expect(toHex(v4)).toBe('877760dd24cc14067f451d069cfd06648d864b2aa47d010592ae4debf49b688d');
    expect((await deriveLink(v4, '5', 0, false)).pubKey).toBe('8d0b236deef85b00622d38cb2c05cfdd077b3167cf08a5ec0cdbbed3fe29155d');
    expect(linkPin(v4, '5', 0)).toBe('234319');
  });

  it('reads the link-key version from the campaign options', () => {
    const n2 = '12'.repeat(16);
    const n3 = '34'.repeat(16);
    expect(keyScheme('pin')).toEqual({ version: 1 });
    expect(keyScheme(`pin,k2=${n2}`)).toEqual({ version: 2, nonce: n2 });
    expect(keyScheme(`k3=${n3},tiers`)).toEqual({ version: 3, nonce: n3 });
    expect(keyScheme(`k2=${n2},k3=${n3}`)).toEqual({ version: 3, nonce: n3 });
    expect(keyScheme('k3=xyz')).toEqual({ version: 1 });
    expect(keyScheme(`k4=${n3},tiers`)).toEqual({ version: 4, nonce: n3 });
    expect(keyScheme(`k3=${n2},k4=${n3}`)).toEqual({ version: 4, nonce: n3 });
    expect(keyNonceOption(n3)).toBe(`k4=${n3}`); // new campaigns: v4
    expect(keyNonceOption(n3, 3)).toBe(`k3=${n3}`);
    expect(keyNonceOption(n2, 2)).toBe(`k2=${n2}`);
    expect(`pin,tiers,${keyNonceOption(n3)}`.length).toBeLessThanOrEqual(64); // MaxOptionsLength
    // v4 is one line (Ledger signs no line break in the sign-data format) and names itself first.
    const v4 = campaignMasterMessage('dev', REALM, 'g1x', 'https://coo.example', '5', n3, 4);
    expect(v4).not.toContain('\n');
    expect(v4).toMatch(/^Coo link keys v4 for campaign #5 on https:\/\/coo\.example /);
    expect(v4).toContain(`nonce ${n3}`);
    const v3 = campaignMasterMessage('dev', REALM, 'g1x', 'https://coo.example', '5', n3, 3);
    expect(v3.split('\n')[0]).toBe('Coo link keys v3');
    expect(v3.split('\n').slice(1)).toEqual(campaignMasterMessage('dev', REALM, 'g1x', 'https://coo.example', '5', n3).split('\n').slice(1));
  });

  it('PIN links sign with scrypt(PIN, secret)', async () => {
    const master = new Uint8Array(32).fill(7);
    const l = await deriveLink(master, '1', 3, true);
    expect(l.pin).toMatch(/^\d{6}$/);
    expect(l.pin).toBe(linkPin(master, '1', 3));
    expect(l.pubKey).not.toBe(seedToPubKey(l.seed));
    const good = await signingSeed(l.seed, l.pin);
    expect(seedToPubKey(good)).toBe(l.pubKey);
    const wrong = await signingSeed(l.seed, l.pin === '000000' ? '000001' : '000000');
    expect(seedToPubKey(wrong)).not.toBe(l.pubKey);
    const msg = claimMessage('dev', REALM, '1', BOB, BOB);
    expect(verifyClaim(l.pubKey, msg, signClaim(good, msg))).toBe(true);
  }, 30_000);
});

describe('stored links', () => {
  it('match the master that derived them, and no other', async () => {
    const mine = new Uint8Array(32).fill(1);
    const other = new Uint8Array(32).fill(2);
    const plain = await deriveLink(mine, '9', 4, false);
    expect(isDerivedBy(mine, '9', plain)).toBe(true);
    expect(isDerivedBy(other, '9', plain)).toBe(false); // another account's key
    expect(isDerivedBy(mine, '10', plain)).toBe(false); // another campaign
    expect(isDerivedBy(mine, '9', { ...plain, pubKey: seedToPubKey(linkSecret(mine, '9', 5)) })).toBe(false);
    expect(isDerivedBy(mine, '9', { seed: plain.seed, pubKey: plain.pubKey })).toBe(false); // no index: legacy random key
    const pin = await deriveLink(mine, '9', 1, true);
    expect(isDerivedBy(mine, '9', pin)).toBe(true);
    expect(isDerivedBy(other, '9', pin)).toBe(false);
    expect(isDerivedBy(mine, '9', { ...pin, pin: pin.pin === '000000' ? '000001' : '000000' })).toBe(false);
  }, 30_000);
});

describe('random top-up', () => {
  it('keeps 1 unit per gift still to make, beyond what links already hold', () => {
    // 10 gifts, pot 100: 8 links made holding 95, 2 open slots, 5 unallocated.
    const c = { pot: 100n, maxClaims: 10 };
    expect(randomTopUpMinPot(c, 0, 2, 5n)).toBe(0n);
    expect(randomTopUpMinPot(c, 5, 2, 5n)).toBe(2n); // 7 new + open gifts need 7, 5 left
    expect(randomTopUpMinPot(c, 3, 2, 5n)).toBe(0n);
    // Unknown allocation: only the realm's rule (pot ≥ 1 per gift).
    expect(randomTopUpMinPot(c, 95, 2, null)).toBe(5n);
    // The realm's rule still applies when the browser knows more.
    expect(randomTopUpMinPot({ pot: 10n, maxClaims: 10 }, 4, 0, 50n)).toBe(4n);
  });
});

describe('sealed amounts', () => {
  const link1 = '2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811';

  it('matches the realm commitment (z4 filetest golden)', () => {
    expect(sealCommit('1', link1, 600n, 'a'.repeat(32))).toBe('a3c07631c1eb96fceffe9ebba7823af4');
  });

  it('seals for the link holder only', () => {
    const secret = linkSecret(new Uint8Array(32).fill(3), '7', 0);
    const other = linkSecret(new Uint8Array(32).fill(3), '7', 1);
    const pub = seedToPubKey(secret);
    const seal = sealAmount('7', pub, secret, 123_456n);
    expect(seal).toMatch(/^[0-9a-f]{48}$/);
    const opened = openSeal('7', pub, secret, seal)!;
    expect(opened.amount).toBe(123_456n);
    expect(sealCommit('7', pub, 123_456n, opened.salt)).toBe(seal.slice(0, 32));
    expect(openSeal('7', pub, other, seal)).toBeNull(); // another link's secret
    expect(openSeal('8', pub, secret, seal)).toBeNull(); // another campaign
    const tampered = seal.slice(0, 47) + (seal.endsWith('0') ? '1' : '0');
    expect(openSeal('7', pub, secret, tampered)).toBeNull();
    // Same amount, different links: unlinkable seals.
    expect(sealAmount('7', seedToPubKey(other), other, 123_456n).slice(32)).not.toBe(seal.slice(32));
    expect(() => sealAmount('7', pub, secret, 0n)).toThrow();
  });
});
