/**
 * End-to-end against a running gnodev + keeper (make chain, make bootstrap,
 * make keeper). Uses the same library code as the web app.
 *
 *  1. fixed GNOT: derived links with sealed message cards → keeper-submitted claim
 *     to a never-funded address (the keeper earns the claim fee) →
 *     replay / revoked rejections → self claim → pause → third party cannot close →
 *     creator close, then purge.
 *  2. GRC20 lucky gifts: Approve + CreateCampaign in one tx, sealed random amounts,
 *     keeper-submitted claim pays FOO, top-up + extend, creator close.
 *  3. shared QR: gatekeeper-only, PoW, once per address, per-IP limit.
 *  4. PIN links: scrypt(PIN, secret) signing key.
 *  5. v2 link keys: a per-campaign nonce in the options, one signature per campaign.
 *  6. v3 link keys (new campaigns): as v2, the master taken from the signature with s in its low form.
 */
import { readFileSync } from 'node:fs';
import { bech32 } from '@scure/base';
import { beforeAll, describe, expect, it } from 'vitest';

import { openCard, sealCard } from '../src/lib/card';
import { activeLinks, addLinksGas, claimMessage, CLOSE_GAS, cooCalls, CooReader, createGas, parseTxNumber, PURGE_GAS, serviceFee, signClaim, topUpGas, type CreateParams } from '../src/lib/coo';
import { campaignMasterMessage, deriveLink, keyNonce, keyNonceOption, masterFromSignature, masterMessage, newKeyNonce, signingSeed } from '../src/lib/linkKeys';
import { clearMasters, getMaster } from '../src/lib/masterKey';
import { solvePow } from '../src/lib/pow';
import { KeeperClient, KeeperError, keeperServes } from '../src/lib/keeper';
import { openSeal, sealAmount } from '../src/lib/seal';
import { RpcClient } from '../src/lib/rpc';
import { MnemonicSigner } from '../src/lib/mnemonicSigner';
import { LegacySignatureUnsupported, type WalletSigner } from '../src/lib/signer';
import { randomSplit } from '../src/lib/split';
import { sendSized } from '../src/lib/txGas';

const RPC = process.env.COO_RPC_URL ?? 'http://127.0.0.1:26657';
const CHAIN = process.env.COO_CHAIN_ID ?? 'dev';
const REALM = process.env.COO_REALM ?? 'gno.land/r/nym-coogift777/coo';
const KEEPER = process.env.COO_KEEPER_URL ?? 'http://127.0.0.1:8095';
const FOO = 'gno.land/r/demo/defi/foo20.FOO';

const accounts = JSON.parse(readFileSync(new URL('../../config/dev-accounts.json', import.meta.url), 'utf8')) as {
  accounts: Record<string, { address: string; mnemonic: string }>;
};
const acct = (n: string) => accounts.accounts[n]!;
const freshAddress = () => bech32.encode('g', bech32.toWords(crypto.getRandomValues(new Uint8Array(20))));

const rpc = new RpcClient(RPC);
const coo = new CooReader(rpc, REALM);
const keeper = new KeeperClient(KEEPER);
const signer = (n: string) => MnemonicSigner.fromMnemonic(n, acct(n).mnemonic, CHAIN, RPC);

type CreateInput = Omit<CreateParams, 'claimEnd' | 'cardLen' | 'claimFee'> & { claimEnd?: number; cardLen?: number; claimFee?: bigint };

/** CreateCampaign as the web sends it: the realm's card size and claim fee as quoted, gas sized by simulation (deposit attached). */
async function create(s: MnemonicSigner, p: CreateInput): Promise<string> {
  const cfg = await coo.config();
  const params: CreateParams = { claimEnd: cfg.now + 3600, serviceFee: serviceFee(cfg, p.maxClaims), cardLen: cfg.cardLen, claimFee: cfg.claimFee, ...p };
  const tx = await sendSized(s, rpc, cooCalls.createCampaign(REALM, cfg.address, params), createGas(params));
  const id = parseTxNumber(tx.data);
  expect(id).not.toBeNull();
  return id!;
}

const MESSAGE = 'Thanks for coming! 🐦';

/** AddLinks entries: <pubkey>[:<seal>]:<card>, the card sealed with the link secret. */
async function entries(id: string, links: { pubKey: string; seed: string }[], seals?: string[]): Promise<string[]> {
  const { cardLen } = (await coo.campaign(id))!;
  return links.map((k, i) => [k.pubKey, ...(seals ? [seals[i]!] : []), sealCard(id, k.seed, MESSAGE, cardLen)].join(':'));
}

async function master(s: MnemonicSigner) {
  return masterFromSignature((await s.signArbitrary(masterMessage(CHAIN, REALM, s.address, 'http://localhost:5175'))).signature);
}

async function fooBalance(addr: string): Promise<bigint> {
  return BigInt(await rpc.qeval('gno.land/r/demo/defi/foo20', `BalanceOf(${JSON.stringify(addr)})`));
}

describe('coo v2 e2e', () => {
  // gnodev loads example packages lazily and reloads the node when it does;
  // touch foo20 first so that reload never lands in the middle of a test tx.
  beforeAll(async () => {
    await rpc.qeval('gno.land/r/demo/defi/foo20', 'TotalSupply()');
    await new Promise((r) => setTimeout(r, 1500));
  });

  it('fixed GNOT: derived links, keeper + self claim, revoke, pause, close and purge', async () => {
    const alice = await signer('alice');
    const bob = await signer('bob');
    const info = await keeper.info();
    expect(info.chainId).toBe(CHAIN);
    expect(info.keeper).toBe(acct('keeper').address);

    // A card size other than the realm's (it changed after the creator was quoted) is refused before anything is sent.
    const cardLen = (await coo.config()).cardLen;
    await expect(create(alice, { title: 'stale quote', asset: 'ugnot', mode: 'fixed', pot: 1_000n, maxClaims: 1, cardLen: cardLen + 1 })).rejects.toThrow(/card length changed/);
    // So is a claim fee other than the realm's.
    const claimFee = (await coo.config()).claimFee;
    await expect(create(alice, { title: 'stale fee', asset: 'ugnot', mode: 'fixed', pot: 1_000n, maxClaims: 1, claimFee: claimFee + 1n })).rejects.toThrow(/claim fee changed/);

    const id = await create(alice, { title: 'E2E <gifts> & "quotes"', asset: 'ugnot', mode: 'fixed', pot: 1_500_000n, maxClaims: 3 });
    const c = (await coo.campaign(id))!;
    expect(c).toMatchObject({ title: 'E2E <gifts> & "quotes"', amountPerClaim: 500_000n, giftReserve: 1_500_000n, claimFee, feeReserve: 3n * claimFee });
    expect(keeperServes(info, c)).toBe(true);

    // Links derived from alice's wallet signature: a second derivation (another device) gives the same keys.
    const m = await master(alice);
    const keys = await Promise.all([0, 1, 2].map((i) => deriveLink(m, id, i, false)));
    const again = await deriveLink(await master(alice), id, 1, false);
    expect(again.pubKey).toBe(keys[1]!.pubKey);
    await alice.call(cooCalls.addLinks(REALM, id, await entries(id, keys)), { gasWanted: addLinksGas(3, 4096) });
    expect((await coo.allLinks(id)).length).toBe(3);
    // Only the link secret opens the card.
    const card0 = await coo.linkCard(id, keys[0]!.pubKey);
    expect(card0).toHaveLength(c.cardLen);
    expect(openCard(id, keys[0]!.seed, card0)).toBe(MESSAGE);
    expect(openCard(id, keys[1]!.seed, card0)).toBeNull();

    // Keeper-submitted claim to a brand-new address that has never held any coins.
    const recipient = freshAddress();
    expect(await rpc.getAccount(recipient)).toBeNull();
    const sig = signClaim(keys[0]!.seed, claimMessage(CHAIN, REALM, id, recipient, info.keeper));
    const res = await keeper.claim({ campaignId: id, pubKey: keys[0]!.pubKey, recipient, signature: sig });
    expect(res).toMatchObject({ amount: '500000', asset: 'ugnot' });
    expect(await rpc.balance(recipient)).toBe(500_000n);
    // The claim deleted the card (its storage refund went to the keeper); the keeper was paid one claim fee.
    expect(await coo.linkCard(id, keys[0]!.pubKey)).toBe('');
    expect((await coo.campaign(id))!.feeReserve).toBe(2n * claimFee);

    await expect(keeper.claim({ campaignId: id, pubKey: keys[0]!.pubKey, recipient, signature: sig })).rejects.toMatchObject({ code: 'already_claimed', status: 409 });
    await expect(keeper.claim({ campaignId: id, pubKey: keys[1]!.pubKey, recipient: acct('platform').address, signature: sig })).rejects.toBeInstanceOf(KeeperError);
    // A recipient with a broken bech32 checksum would fail on chain (and cost the keeper gas): refused up front.
    const fresh = freshAddress();
    const badSum = fresh.slice(0, -1) + (fresh.endsWith('q') ? 'p' : 'q');
    const badSig = signClaim(keys[1]!.seed, claimMessage(CHAIN, REALM, id, badSum, info.keeper));
    await expect(keeper.claim({ campaignId: id, pubKey: keys[1]!.pubKey, recipient: badSum, signature: badSig })).rejects.toMatchObject({ code: 'invalid_argument', status: 400 });

    // The keeper indexed the claim with the same tx hash (live notifications).
    await expect
      .poll(async () => (await keeper.events(id)).events.find((e) => e.type === 'Claimed')?.txHash, { timeout: 15_000, interval: 500 })
      .toBe(res.txHash);

    // Revoke link 3: the keeper refuses it before broadcasting.
    await alice.call(cooCalls.revokeLink(REALM, id, keys[2]!.pubKey));
    const sig3 = signClaim(keys[2]!.seed, claimMessage(CHAIN, REALM, id, recipient, info.keeper));
    await expect(keeper.claim({ campaignId: id, pubKey: keys[2]!.pubKey, recipient, signature: sig3 })).rejects.toMatchObject({ code: 'inactive' });

    // bob self-claims link 2 (he pays the gas; no claim fee: it stays with the campaign).
    const selfSig = signClaim(keys[1]!.seed, claimMessage(CHAIN, REALM, id, bob.address, bob.address));
    expect(parseTxNumber((await bob.call(cooCalls.claim(REALM, id, keys[1]!.pubKey, bob.address, bob.address, selfSig))).data)).toBe('500000');
    expect((await coo.campaign(id))!.feeReserve).toBe(2n * claimFee);

    await alice.call(cooCalls.setPaused(REALM, id, true));
    expect((await coo.campaign(id))!.status).toBe('paused');

    // Only the creator closes: bob is refused; alice closes (refund), then purges the link storage.
    await expect(bob.call(cooCalls.close(REALM, id))).rejects.toThrow(/only the campaign creator can close/);
    const closed = await alice.call(cooCalls.close(REALM, id), { gasWanted: CLOSE_GAS });
    expect(parseTxNumber(closed.data)).toBe('500000'); // revoked link's gift
    // The unpaid claim fees (the self-claim's and the revoked link's) come back with the gift.
    expect(await coo.campaign(id)).toMatchObject({ status: 'closed', claimed: 2, purged: false, refundedGift: 500_000n, giftReserve: 0n, refundedFee: 2n * claimFee, feeReserve: 0n });
    await alice.call(cooCalls.purge(REALM, id), { gasWanted: PURGE_GAS });
    expect(await coo.campaign(id)).toMatchObject({ status: 'closed', purged: true });
    expect(await coo.link(id, keys[0]!.pubKey)).toBeNull();

    expect(await rpc.qeval(REALM, 'IsSolvent()')).toBe('true');
    expect((await coo.reserves()).every((r) => r.solvent && r.balance >= r.reserve)).toBe(true);
    // alice's campaigns page newest first, below a given id.
    const creator = acct('alice').address;
    expect((await coo.campaignsByCreator(creator, 1))[0]?.id).toBe(id);
    expect((await coo.campaignsByCreator(creator, 1, id)).every((older) => BigInt(older.id) < BigInt(id))).toBe(true);
    expect(await coo.keepers()).toContainEqual(expect.objectContaining({ address: acct('keeper').address, active: true }));
  }, 180_000);

  it('GRC20 lucky gifts: Approve + Create in one tx, random amounts, top-up, extend', async () => {
    const alice = await signer('alice');
    const info = await keeper.info();
    await alice.call({ pkgPath: 'gno.land/r/demo/defi/foo20', func: 'Faucet', args: [] });
    const foo0 = await fooBalance(alice.address);
    expect(foo0).toBeGreaterThanOrEqual(10_000n);
    expect((await coo.tokenInfo(FOO, alice.address))!).toMatchObject({ symbol: 'FOO', decimals: 4, native: false });

    const id = await create(alice, { title: 'Lucky FOO', asset: FOO, mode: 'sealed', pot: 10_000n, maxClaims: 3 });
    expect(await fooBalance(alice.address)).toBe(foo0 - 10_000n);
    expect((await coo.campaign(id))!).toMatchObject({ asset: FOO, mode: 'sealed', pot: 10_000n, giftReserve: 10_000n });

    const m = await master(alice);
    const keys = await Promise.all([0, 1, 2].map((i) => deriveLink(m, id, i, false)));
    const amounts = randomSplit(10_000n, 3);
    const seals = keys.map((k, i) => sealAmount(id, k.pubKey, k.seed, amounts[i]!));
    await expect(alice.call(cooCalls.addLinks(REALM, id, keys.map((k, i) => `${k.pubKey}:${amounts[i]}`)), { gasWanted: addLinksGas(3, 4096) })).rejects.toThrow(/seal/);
    await alice.call(cooCalls.addLinks(REALM, id, await entries(id, keys, seals)), { gasWanted: addLinksGas(3, 4096) });
    // Before the claim the chain shows only the seal, not the amount.
    const before = (await coo.link(id, keys[1]!.pubKey))!;
    expect(before).toMatchObject({ amount: 0n, sealed: seals[1] });
    const opened = keys.map((k, i) => openSeal(id, k.pubKey, k.seed, seals[i]!)!);
    expect(opened.map((o) => o.amount)).toEqual(amounts);

    const claimOf = (i: number, to: string, open = opened[i]!) => ({
      campaignId: id,
      pubKey: keys[i]!.pubKey,
      recipient: to,
      signature: signClaim(keys[i]!.seed, claimMessage(CHAIN, REALM, id, to, info.keeper)),
      amount: open.amount.toString(),
      salt: open.salt,
    });
    const to = freshAddress();
    // A wrong amount does not open the seal; neither does a missing salt.
    await expect(keeper.claim(claimOf(1, to, { ...opened[1]!, amount: opened[1]!.amount + 1n }))).rejects.toMatchObject({ code: 'bad_signature' });
    await expect(keeper.claim({ ...claimOf(1, to), salt: undefined, amount: undefined })).rejects.toMatchObject({ code: 'bad_signature' });
    const res = await keeper.claim(claimOf(1, to));
    expect(res).toMatchObject({ asset: FOO, amount: amounts[1]!.toString() });
    expect(await fooBalance(to)).toBe(amounts[1]);
    expect((await coo.link(id, keys[1]!.pubKey))!).toMatchObject({ amount: amounts[1], claimed: true });

    // Concurrent claims share the keeper's queue (group commit); each gets its own amount.
    const [toA, toB] = [freshAddress(), freshAddress()];
    const both = await Promise.all([keeper.claim(claimOf(0, toA)), keeper.claim(claimOf(2, toB))]);
    expect(both.map((r) => r.amount)).toEqual([amounts[0]!.toString(), amounts[2]!.toString()]);
    expect([await fooBalance(toA), await fooBalance(toB)]).toEqual([amounts[0], amounts[2]]);
    expect((await coo.campaign(id))!.giftReserve).toBe(0n);

    // Top up: one more link and 500 FOO (Approve + TopUp in one tx), then extend by a day.
    const cfg = await coo.config();
    const c1 = (await coo.campaign(id))!;
    await sendSized(alice, rpc, cooCalls.topUp(REALM, cfg.address, c1, 1, 500n, serviceFee(cfg, 1, false)), topUpGas(c1, 1));
    const c2 = (await coo.campaign(id))!;
    expect(c2).toMatchObject({ maxClaims: 4, pot: 10_500n, giftReserve: 500n });
    await alice.call(cooCalls.extend(REALM, id, c2.claimEnd + 86400));
    expect((await coo.campaign(id))!.claimEnd).toBe(c2.claimEnd + 86400);

    const fooBefore = await fooBalance(alice.address);
    await alice.call(cooCalls.close(REALM, id), { gasWanted: 100_000_000 });
    expect(await fooBalance(alice.address)).toBe(fooBefore + 500n);
  }, 180_000);

  it('shared QR: gatekeeper only, proof of work, once per address, per-IP limit', async () => {
    const platform = await signer('platform');
    const bob = await signer('bob');
    const info = await keeper.info();
    expect(info.shared?.enabled).toBe(true);

    const id = await create(platform, { title: 'Booth', asset: 'ugnot', mode: 'shared', pot: 400_000n, maxClaims: 4, gatekeeper: info.keeper });
    const m = await master(platform);
    const qr = await deriveLink(m, id, 0, false);
    await platform.call(cooCalls.addLinks(REALM, id, await entries(id, [qr])), { gasWanted: addLinksGas(1, 4096) });

    const claim = async (to: string, withProof = true) => {
      const signature = signClaim(qr.seed, claimMessage(CHAIN, REALM, id, to, info.keeper));
      if (!withProof) return keeper.claim({ campaignId: id, pubKey: qr.pubKey, recipient: to, signature });
      const ch = await keeper.challenge(id);
      return keeper.claim({ campaignId: id, pubKey: qr.pubKey, recipient: to, signature, challenge: ch.challenge, nonce: await solvePow(ch.challenge, to, ch.bits) });
    };

    const a = freshAddress();
    await expect(claim(a, false)).rejects.toMatchObject({ code: 'challenge_failed', status: 403 });
    expect((await claim(a)).amount).toBe('100000');
    expect(await coo.hasClaimed(id, a)).toBe(true);
    await expect(claim(a)).rejects.toMatchObject({ code: 'already_claimed' });

    // Direct submission bypassing the keeper is refused by the realm.
    const selfSig = signClaim(qr.seed, claimMessage(CHAIN, REALM, id, bob.address, bob.address));
    await expect(bob.call(cooCalls.claim(REALM, id, qr.pubKey, bob.address, bob.address, selfSig))).rejects.toThrow(/gatekeeper/);

    await claim(freshAddress());
    await claim(freshAddress());
    // Default COO_SHARED_PER_IP=3: a 4th claim from the same IP is refused.
    await expect(claim(freshAddress())).rejects.toMatchObject({ code: 'rate_limited', status: 429 });
    expect((await coo.campaign(id))!.claimed).toBe(3);
    expect(activeLinks((await coo.campaign(id))!)).toBe(1);
    await platform.call(cooCalls.close(REALM, id), { gasWanted: 100_000_000 });
  }, 180_000);

  it('PIN links sign with scrypt(PIN, secret)', async () => {
    const alice = await signer('alice');
    const info = await keeper.info();
    const id = await create(alice, { title: 'PIN gift', asset: 'ugnot', mode: 'fixed', pot: 100_000n, maxClaims: 1, options: 'pin' });
    expect((await coo.campaign(id))!.options).toBe('pin');
    const l = await deriveLink(await master(alice), id, 0, true);
    await alice.call(cooCalls.addLinks(REALM, id, await entries(id, [l])), { gasWanted: addLinksGas(1, 4096) });

    // The URL secret alone is not the key.
    const to = freshAddress();
    const bare = signClaim(l.seed, claimMessage(CHAIN, REALM, id, to, info.keeper));
    await expect(keeper.claim({ campaignId: id, pubKey: l.pubKey, recipient: to, signature: bare })).rejects.toMatchObject({ code: 'bad_signature' });
    const seed = await signingSeed(l.seed, l.pin);
    const res = await keeper.claim({ campaignId: id, pubKey: l.pubKey, recipient: to, signature: signClaim(seed, claimMessage(CHAIN, REALM, id, to, info.keeper)) });
    expect(res.amount).toBe('100000');
  }, 120_000);

  it('v2 link keys: the campaign nonce lives in the options; its own signature recovers the links', async () => {
    const alice = await signer('alice');
    const info = await keeper.info();
    const nonce = newKeyNonce();
    const options = `pin,${keyNonceOption(nonce, 2)}`;
    const id = await create(alice, { title: 'v2 keys', asset: 'ugnot', mode: 'fixed', pot: 100_000n, maxClaims: 1, options });
    const c = (await coo.campaign(id))!;
    expect(c.options).toBe(options);
    expect(keyNonce(c.options)).toBe(nonce);

    const origin = 'http://localhost:5175';
    const m2 = async () => masterFromSignature((await alice.signArbitrary(campaignMasterMessage(CHAIN, REALM, alice.address, origin, id, keyNonce(c.options)!))).signature);
    const l = await deriveLink(await m2(), id, 0, true);
    await alice.call(cooCalls.addLinks(REALM, id, await entries(id, [l])), { gasWanted: addLinksGas(1, 4096) });
    // Recovery: signing the same campaign message again finds the registered key; the v1 master does not.
    expect((await deriveLink(await m2(), id, 0, true)).pubKey).toBe(l.pubKey);
    expect((await deriveLink(await master(alice), id, 0, true)).pubKey).not.toBe(l.pubKey);
    expect((await coo.allLinks(id)).map((x) => x.pubKey)).toEqual([l.pubKey]);

    const to = freshAddress();
    const seed = await signingSeed(l.seed, l.pin);
    const res = await keeper.claim({ campaignId: id, pubKey: l.pubKey, recipient: to, signature: signClaim(seed, claimMessage(CHAIN, REALM, id, to, info.keeper)) });
    expect(res.amount).toBe('100000');
  }, 120_000);

  it('v4 link keys (new campaigns): the campaign nonce in k4, signed in the sign-data format', async () => {
    const alice = await signer('alice');
    const info = await keeper.info();
    const nonce = newKeyNonce();
    const options = keyNonceOption(nonce);
    expect(options).toBe(`k4=${nonce}`);
    const id = await create(alice, { title: 'v4 keys', asset: 'ugnot', mode: 'fixed', pot: 100_000n, maxClaims: 1, options });
    const c = (await coo.campaign(id))!;
    const origin = 'http://localhost:5175';
    clearMasters();
    const m = await getMaster(alice, CHAIN, REALM, origin, c);
    const l = await deriveLink(m, id, 0, false);
    await alice.call(cooCalls.addLinks(REALM, id, await entries(id, [l])), { gasWanted: addLinksGas(1, 4096) });
    // Recovery: a fresh master (another device) finds the registered key.
    clearMasters();
    expect((await deriveLink(await getMaster(alice, CHAIN, REALM, origin, c), id, 0, false)).pubKey).toBe(l.pubKey);

    const to = freshAddress();
    const res = await keeper.claim({ campaignId: id, pubKey: l.pubKey, recipient: to, signature: signClaim(l.seed, claimMessage(CHAIN, REALM, id, to, info.keeper)) });
    expect(res.amount).toBe('100000');
  }, 120_000);

  it('v3 campaign on a wallet that no longer signs the legacy document: links through the sign-data fallback', async () => {
    const alice = await signer('alice');
    const info = await keeper.info();
    const nonce = newKeyNonce();
    // Created before sign-data (k3): Adena 1.24+ refuses its legacy link-key request.
    const id = await create(alice, { title: 'v3 on Adena 1.24', asset: 'ugnot', mode: 'fixed', pot: 100_000n, maxClaims: 1, options: keyNonceOption(nonce, 3) });
    const c = (await coo.campaign(id))!;
    const current: WalletSigner = {
      kind: 'adena', label: 'Adena 1.24', getAddress: () => alice.getAddress(), call: (x, o) => alice.call(x, o), callMany: (x, o) => alice.callMany(x, o),
      signData: (r) => alice.signData(r),
      signArbitrary: async () => { throw new LegacySignatureUnsupported(); },
    };
    const origin = 'http://localhost:5175';
    clearMasters();
    const m = await getMaster(current, CHAIN, REALM, origin, c);
    const l = await deriveLink(m, id, 0, false);
    await alice.call(cooCalls.addLinks(REALM, id, await entries(id, [l])), { gasWanted: addLinksGas(1, 4096) });
    // Another device on a current wallet recovers it.
    clearMasters();
    expect((await deriveLink(await getMaster(current, CHAIN, REALM, origin, c), id, 0, false)).pubKey).toBe(l.pubKey);

    const to = freshAddress();
    const res = await keeper.claim({ campaignId: id, pubKey: l.pubKey, recipient: to, signature: signClaim(l.seed, claimMessage(CHAIN, REALM, id, to, info.keeper)) });
    expect(res.amount).toBe('100000');
  }, 120_000);
});
