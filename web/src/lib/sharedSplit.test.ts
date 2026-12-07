import { describe, expect, it } from 'vitest';

import { createDeposit, serviceFee, type Campaign, type CooReader } from './coo';
import type { RpcClient } from './rpc';
import type { ContractCall, WalletSigner } from './signer';
import {
  DEFAULT_DEPOSIT_BUDGET,
  depositBudget,
  MESSAGE_BASE_BYTES,
  maxGiftsPerMessage,
  missingGifts,
  parseCoinParam,
  SLOT_OVERHEAD_BYTES,
  splitGifts,
  topUpParts,
} from './sharedSplit';
import { topUpDeposit } from './coo';

const FOO = 'gno.land/r/demo/defi/foo20.FOO';
const cfg = { campaignFee: 5_000_000n, linkFee: 10_000n };

describe('shared campaigns in several transactions', () => {
  it('sizes a part to the deposit budget with headroom', () => {
    // 1MB budget: 90% of it, minus the message base, in 952-byte slots (852-character cards).
    expect(maxGiftsPerMessage(852, DEFAULT_DEPOSIT_BUDGET)).toBe(903);
    // The model stays above what gnodev measured (gno 71169cb6e): bytes of CreateCampaign shared n gifts.
    const measured: [number, number][] = [
      [100, 120_533],
      [500, 491_108],
      [501, 500_081],
      [1000, 971_499],
      [2000, 1_906_727],
    ];
    for (const [n, bytes] of measured) expect(MESSAGE_BASE_BYTES + n * (852 + SLOT_OVERHEAD_BYTES), String(n)).toBeGreaterThan(bytes);
    // A part of 903 fits the chain's 1MB with room to spare.
    expect(36_300 + 903 * 936).toBeLessThan(1_000_000);
    expect(maxGiftsPerMessage(0, DEFAULT_DEPOSIT_BUDGET)).toBe(10_000); // no cards, no claim slots
    expect(maxGiftsPerMessage(852, { deposit: 2_000_000n, price: 100n })).toBe(0); // nothing fits
    expect(maxGiftsPerMessage(852, { deposit: 1_000_000_000n, price: 100n }, 200_000_000)).toBe(684); // the gas cap binds
  });

  it('splits gifts into as few, even parts as possible', () => {
    expect(splitGifts(3000, 903)).toEqual([750, 750, 750, 750]);
    expect(splitGifts(1000, 903)).toEqual([500, 500]);
    expect(splitGifts(903, 903)).toEqual([903]);
    expect(splitGifts(10, 3)).toEqual([3, 3, 2, 2]);
    expect(splitGifts(0, 903)).toEqual([]);
    expect(() => splitGifts(5, 0)).toThrow();
    for (const total of [1, 904, 2711, 10_000]) {
      const parts = splitGifts(total, 903);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      expect(Math.max(...parts)).toBeLessThanOrEqual(903);
    }
  });

  it('takes the same pot and fees as one CreateCampaign', () => {
    const per = 1_000n;
    const total = 3000;
    const parts = splitGifts(total, 903);
    for (const asset of ['ugnot', FOO]) {
      const one = createDeposit({ asset, pot: per * BigInt(total), serviceFee: serviceFee(cfg, total) });
      const first = createDeposit({ asset, pot: per * BigInt(parts[0]!), serviceFee: serviceFee(cfg, parts[0]!) });
      const rest = parts.slice(1).map((n) => topUpDeposit({ asset }, per * BigInt(n), serviceFee(cfg, n, false)));
      expect({ ugnot: first.ugnot + rest.reduce((a, d) => a + d.ugnot, 0n), token: first.token + rest.reduce((a, d) => a + d.token, 0n) }).toEqual(one);
    }
  });

  it('reads the chain deposit parameters, or falls back to gno.land defaults', async () => {
    expect(parseCoinParam('"100000000ugnot"')).toBe(100_000_000n);
    expect(parseCoinParam('100ugnot')).toBe(100n);
    expect(parseCoinParam('"5foo"')).toBeNull();
    const rpc = (values: Record<string, string>) =>
      ({
        abciQuery: async (path: string) => {
          const v = values[path];
          return { data: v === undefined ? null : new TextEncoder().encode(v), value: null, error: null, log: '' };
        },
      }) as unknown as RpcClient;
    expect(await depositBudget(rpc({ 'params/vm:p:default_deposit': '"50000000ugnot"', 'params/vm:p:storage_price': '"200ugnot"' }))).toEqual({ deposit: 50_000_000n, price: 200n });
    expect(await depositBudget(rpc({}))).toEqual(DEFAULT_DEPOSIT_BUDGET);
    const down = { abciQuery: async () => Promise.reject(new Error('down')) } as unknown as RpcClient;
    expect(await depositBudget(down)).toEqual(DEFAULT_DEPOSIT_BUDGET);
  });

  it('stops at a refused part and continues later with what is missing', async () => {
    // A shared campaign created with its first 750 of 3000 gifts.
    let maxClaims = 750;
    const target = 3000;
    const campaign = () => ({ id: '9', asset: 'ugnot', mode: 'shared', amountPerClaim: 1_000n, maxClaims, cardLen: 852, linkCount: 0, claimed: 0 }) as unknown as Campaign;
    const reader = { campaign: async () => campaign(), config: async () => ({ ...cfg, address: 'g1coo' }) } as unknown as CooReader;
    const sent: ContractCall[][] = [];
    let refuseAt = 2; // the wallet refuses the second top-up
    const send = async (calls: ContractCall[]) => {
      if (sent.length + 1 === refuseAt) throw new Error('Request rejected in Adena.');
      sent.push(calls);
      maxClaims += Number(calls[calls.length - 1]!.args[1]);
    };
    const realmSpenderOk = { realm: 'gno.land/r/jinoosss/coo' };
    // realmSpender checks the realm address: use the one the path gives.
    const { packageAddress } = await import('./keys');
    (reader as unknown as { config: () => Promise<unknown> }).config = async () => ({ ...cfg, address: packageAddress(realmSpenderOk.realm) });
    const steps: number[] = [];
    const run = (parts: number[]) =>
      topUpParts({ signer: {} as WalletSigner, rpc: {} as RpcClient, reader, realm: realmSpenderOk.realm, id: '9', parts, onStep: (i, _n, phase) => phase === 'preparing' && steps.push(i), send });

    await expect(run(splitGifts(missingGifts(target, maxClaims), 903))).rejects.toThrow(/rejected/);
    expect(maxClaims).toBe(750 + 750); // one part went through
    expect(sent[0]![0]).toMatchObject({ func: 'TopUp', args: ['9', '750', '750000'], send: `${750_000n + 750n * 10_000n}ugnot` });
    // Continue: only what is missing, in parts again.
    expect(missingGifts(target, maxClaims)).toBe(1500);
    refuseAt = 0;
    await run(splitGifts(missingGifts(target, maxClaims), 903));
    expect(maxClaims).toBe(3000);
    expect(missingGifts(target, maxClaims)).toBe(0);
    expect(missingGifts(null, maxClaims)).toBe(0);
    expect(steps).toEqual([0, 1, 0, 1]);
  });
});
