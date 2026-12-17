import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { SIGN_PURPOSE, verifyArbitrary, type ArbitrarySignature } from './arbitrary';
import { fromBase64, toBase64 } from './bytes';
import { secp256k1 } from '@noble/curves/secp256k1.js';

import { campaignMasterMessage, canonicalMasterFromSignature, keyNonceOption, masterFromSignature } from './linkKeys';
import { signOutCreator, startSession, storedSession, useSessionStorage } from './creatorSession';
import { clearMasters, getMaster, hasMaster } from './masterKey';
import { MnemonicSigner } from './mnemonicSigner';
import { LegacySignatureUnsupported, type WalletSigner } from './signer';

const REALM = 'gno.land/r/jinoosss/coo';
const ORIGIN = 'https://coo.example';
const NONCE = 'ab'.repeat(16);
const accounts = JSON.parse(readFileSync(new URL('../../../config/dev-accounts.json', import.meta.url), 'utf8')) as {
  accounts: Record<string, { address: string; mnemonic: string }>;
};
const dev = (n: string) => MnemonicSigner.fromMnemonic(n, accounts.accounts[n]!.mnemonic, 'dev', 'http://127.0.0.1:1');

describe('link-key signatures', () => {
  it('verifies the account and the exact sign bytes', async () => {
    const alice = await dev('alice');
    const bob = await dev('bob');
    const sig = await alice.signArbitrary('hello');
    expect(verifyArbitrary('dev', alice.address, 'hello', sig)).toBe(true);
    expect(verifyArbitrary('dev', bob.address, 'hello', sig)).toBe(false); // another account's key
    expect(verifyArbitrary('dev', alice.address, 'hello!', sig)).toBe(false); // another message
    expect(verifyArbitrary('test11', alice.address, 'hello', sig)).toBe(false); // another chain
    const flipped = fromBase64(sig.signature);
    flipped[10] = flipped[10]! ^ 1;
    expect(verifyArbitrary('dev', alice.address, 'hello', { ...sig, signature: toBase64(flipped) })).toBe(false);
    expect(verifyArbitrary('dev', alice.address, 'hello', { ...sig, signature: 'AAAA' })).toBe(false);
    // A public key wrapped in its proto field is accepted too.
    const wrapped = toBase64(new Uint8Array([0x0a, 0x21, ...fromBase64(sig.pubKey.value)]));
    expect(verifyArbitrary('dev', alice.address, 'hello', { ...sig, pubKey: { ...sig.pubKey, value: wrapped } })).toBe(true);
  });
});

/** The high-S form (r, n - s) of a signature: as valid as the low one. */
function highS(sig: ArbitrarySignature): ArbitrarySignature {
  const s = secp256k1.Signature.fromBytes(fromBase64(sig.signature), 'compact');
  return { ...sig, signature: toBase64(new secp256k1.Signature(s.r, secp256k1.Point.CURVE().n - s.s).toBytes('compact')) };
}

describe('getMaster', () => {
  const campaign = (creator: string, version: 2 | 3 | 4 = 4) => ({ id: '5', options: keyNonceOption(NONCE, version), creator });

  it('signs v4 in the sign-data format, bound to the origin and the link-keys purpose', async () => {
    clearMasters();
    const alice = await dev('alice');
    const v4 = await getMaster(alice, 'dev', REALM, ORIGIN, campaign(alice.address));
    const req = { data: campaignMasterMessage('dev', REALM, alice.address, ORIGIN, '5', NONCE, 4), purpose: SIGN_PURPOSE.linkKeys, origin: ORIGIN };
    expect(v4).toEqual(canonicalMasterFromSignature((await alice.signData(req)).signature, 4));
    // Another origin (a lookalike site) gets a signature that derives other links.
    clearMasters();
    expect(await getMaster(alice, 'dev', REALM, 'https://coo.example.evil', campaign(alice.address))).not.toEqual(v4);
  });

  it('refuses a v4 signature of the legacy document (an Adena older than 1.24)', async () => {
    clearMasters();
    const alice = await dev('alice');
    const old: WalletSigner = { ...alice, kind: 'adena', label: 'x', getAddress: async () => alice.address, call: alice.call, callMany: alice.callMany, signArbitrary: (d) => alice.signArbitrary(d), signData: (r) => alice.signArbitrary(r.data) };
    await expect(getMaster(old, 'dev', REALM, ORIGIN, campaign(alice.address))).rejects.toThrow(/does not verify/);
  });

  it('derives a v2 or v3 campaign from its v4 message when the wallet no longer signs the legacy document', async () => {
    const alice = await dev('alice');
    const current: WalletSigner = {
      ...alice, kind: 'adena', label: 'x', getAddress: async () => alice.address, call: alice.call, callMany: alice.callMany, signData: (r) => alice.signData(r),
      signArbitrary: async () => { throw new LegacySignatureUnsupported(); },
    };
    clearMasters();
    const v4 = await getMaster(alice, 'dev', REALM, ORIGIN, campaign(alice.address, 4));
    for (const v of [2, 3] as const) {
      clearMasters();
      const m = await getMaster(current, 'dev', REALM, ORIGIN, campaign(alice.address, v));
      // The same campaign and nonce under the v4 rules: recovered the same way on any current wallet.
      expect(m).toEqual(v4);
      clearMasters();
      expect(await getMaster(current, 'dev', REALM, ORIGIN, campaign(alice.address, v))).toEqual(m);
      // A wallet that still signs the legacy document keeps the campaign's own version.
      clearMasters();
      expect(await getMaster(alice, 'dev', REALM, ORIGIN, campaign(alice.address, v))).not.toEqual(m);
    }
    // v1 has no nonce of its own: the refusal stands.
    clearMasters();
    await expect(getMaster(current, 'dev', REALM, ORIGIN, { id: '5', options: 'pin', creator: alice.address })).rejects.toBeInstanceOf(LegacySignatureUnsupported);
    // The fallback signature is verified like any other.
    const mixed: WalletSigner = { ...current, signData: async (r) => (await dev('bob')).signData(r) };
    clearMasters();
    await expect(getMaster(mixed, 'dev', REALM, ORIGIN, campaign(alice.address, 3))).rejects.toThrow(/does not verify/);
  });

  it('passes on the error of a wallet that no longer signs the legacy document (v1 to v3)', async () => {
    clearMasters();
    const alice = await dev('alice');
    const current: WalletSigner = {
      ...alice, kind: 'adena', label: 'x', getAddress: async () => alice.address, call: alice.call, callMany: alice.callMany, signData: (r) => alice.signData(r),
      signArbitrary: async () => { throw new Error('legacy refused'); },
    };
    await expect(getMaster(current, 'dev', REALM, ORIGIN, campaign(alice.address, 3))).rejects.toThrow(/legacy refused/);
    expect(await getMaster(current, 'dev', REALM, ORIGIN, campaign(alice.address, 4))).toBeInstanceOf(Uint8Array);
  });

  it('derives the creator master from a verified signature, with the version the campaign was made with', async () => {
    clearMasters();
    const alice = await dev('alice');
    const v2 = await getMaster(alice, 'dev', REALM, ORIGIN, campaign(alice.address, 2));
    expect(v2).toEqual(masterFromSignature((await alice.signArbitrary(campaignMasterMessage('dev', REALM, alice.address, ORIGIN, '5', NONCE))).signature));
    const v3 = await getMaster(alice, 'dev', REALM, ORIGIN, campaign(alice.address, 3));
    expect(v3).toEqual(canonicalMasterFromSignature((await alice.signArbitrary(campaignMasterMessage('dev', REALM, alice.address, ORIGIN, '5', NONCE, 3))).signature));
    expect(v3).not.toEqual(v2);
    // Kept for the session: the next step need not ask the wallet again.
    expect(hasMaster('dev', REALM, ORIGIN, alice.address, campaign(alice.address, 3))).toBe(true);
    expect(hasMaster('dev', REALM, ORIGIN, alice.address, { ...campaign(alice.address, 3), id: '6' })).toBe(false);
    clearMasters();
    expect(hasMaster('dev', REALM, ORIGIN, alice.address, campaign(alice.address, 3))).toBe(false);
  });

  it('forgets the master keys when the creator signs out', async () => {
    clearMasters();
    const data = new Map<string, string>();
    useSessionStorage({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) });
    const alice = await dev('alice');
    startSession('dev', REALM, alice.address, 'signature');
    await getMaster(alice, 'dev', REALM, ORIGIN, campaign(alice.address, 3));
    expect(hasMaster('dev', REALM, ORIGIN, alice.address, campaign(alice.address, 3))).toBe(true);
    signOutCreator();
    expect(storedSession()).toBeNull();
    expect(hasMaster('dev', REALM, ORIGIN, alice.address, campaign(alice.address, 3))).toBe(false);
    useSessionStorage(null);
  });

  it('derives the same v3 and v4 master whichever valid form of the signature the wallet returns', async () => {
    clearMasters();
    const alice = await dev('alice');
    // A wallet returning the high-S form (r, n - s) of the same signature: valid too.
    const high: WalletSigner = {
      ...alice,
      kind: 'adena',
      label: 'x',
      getAddress: async () => alice.address,
      call: alice.call,
      callMany: alice.callMany,
      signArbitrary: async (d) => highS(await alice.signArbitrary(d)),
      signData: async (r) => highS(await alice.signData(r)),
    };
    for (const v of [3, 4] as const) {
      clearMasters();
      const low = await getMaster(alice, 'dev', REALM, ORIGIN, campaign(alice.address, v));
      clearMasters();
      expect(await getMaster(high, 'dev', REALM, ORIGIN, campaign(alice.address, v))).toEqual(low);
    }
    // v2 hashes the bytes as returned: the two forms would derive different links (why v3 exists).
    clearMasters();
    const v2High = await getMaster(high, 'dev', REALM, ORIGIN, campaign(alice.address, 2));
    clearMasters();
    expect(await getMaster(alice, 'dev', REALM, ORIGIN, campaign(alice.address, 2))).not.toEqual(v2High);
  });

  it('refuses a wallet that is not on the creator account', async () => {
    clearMasters();
    const alice = await dev('alice');
    const bob = await dev('bob');
    await expect(getMaster(bob, 'dev', REALM, ORIGIN, campaign(alice.address))).rejects.toThrow(/created by/);
  });

  it('refuses a signature that does not verify (another signer behind the wallet)', async () => {
    clearMasters();
    const alice = await dev('alice');
    const bob = await dev('bob');
    // Reports alice's address but signs with bob's key, like an account switch mid-request.
    const mixed: WalletSigner = { ...bob, kind: 'adena', label: 'x', getAddress: async () => alice.address, signArbitrary: (d) => bob.signArbitrary(d), signData: (r) => bob.signData(r), call: bob.call, callMany: bob.callMany };
    await expect(getMaster(mixed, 'dev', REALM, ORIGIN, campaign(alice.address))).rejects.toThrow(/does not verify/);
    await expect(getMaster(mixed, 'dev', REALM, ORIGIN, campaign(alice.address, 3))).rejects.toThrow(/does not verify/);
  });
});
