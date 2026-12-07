import { describe, expect, it } from 'vitest';

import { chainFee, feeFor, GasPriceTooHigh, parseGasPrice, per1000, priceWithin, readGasPrice } from './fee';
import { parseMaxGasPrice, validMaxGasPrice } from './maxGasPrice';
import type { RpcClient } from './rpc';

describe('transaction fees', () => {
  it('parses auth/gasprice', () => {
    expect(parseGasPrice('{"gas":1000,"price":"1ugnot"}')).toEqual({ gas: 1000n, amount: 1n, denom: 'ugnot' });
    expect(parseGasPrice('{"gas":"10","price":"3ugnot"}')).toEqual({ gas: 10n, amount: 3n, denom: 'ugnot' });
    expect(parseGasPrice('{"gas":0,"price":"1ugnot"}')).toBeNull();
    expect(parseGasPrice('{"gas":1000,"price":"ugnot"}')).toBeNull();
    expect(parseGasPrice('{"gas":-5,"price":"1ugnot"}')).toBeNull();
    expect(parseGasPrice('not json')).toBeNull();
  });

  it('charges gasWanted × price × 1.2, rounded up', () => {
    const gp = { gas: 1000n, amount: 1n, denom: 'ugnot' };
    // 25M gas at 1ugnot/1000gas = 25,000 ugnot, ×1.2 = 30,000 (0.03 GNOT, not a flat 1 GNOT).
    expect(feeFor(25_000_000n, gp)).toEqual({ amount: 30_000n, denom: 'ugnot' });
    expect(feeFor(290_000_000n, { ...gp, amount: 5n })).toEqual({ amount: 1_740_000n, denom: 'ugnot' });
    expect(feeFor(1001n, gp).amount).toBe(2n); // 1.2012 → 2
    expect(feeFor(1n, gp).amount).toBe(1n);
  });
});

describe('gas price limit', () => {
  const gp = (amount: bigint, gas = 1000n) => ({ gas, amount, denom: 'ugnot' });

  it('reads the limit in ugnot per 1000 gas, like the keeper', () => {
    expect(parseMaxGasPrice('3')).toBe(3_000_000n);
    expect(parseMaxGasPrice('2.5')).toBe(2_500_000n);
    expect(parseMaxGasPrice(' 0.000001 ')).toBe(1n);
    for (const bad of ['', '0', '-1', '1e3', '2.1234567', 'abc', undefined]) expect(parseMaxGasPrice(bad), String(bad)).toBeNull();
    expect(validMaxGasPrice('2.5')).toBe(true);
    expect(validMaxGasPrice('0')).toBe(false);
  });

  it('compares the chain price per 1000 gas with the limit', () => {
    expect(priceWithin(gp(3n), 3_000_000n)).toBe(true);
    expect(priceWithin(gp(4n), 3_000_000n)).toBe(false);
    expect(priceWithin(gp(1n, 10n), 2_500_000n)).toBe(false); // 100 per 1000 gas
    expect(priceWithin(gp(1n, 400n), 2_500_000n)).toBe(true); // 2.5 per 1000 gas
    expect(priceWithin(gp(1_000_000n), null)).toBe(true);
  });

  it('refuses to price a transaction above the limit', async () => {
    const rpc = { abciQuery: async () => ({ data: new TextEncoder().encode('{"gas":1000,"price":"5ugnot"}'), value: null, error: null, log: '' }) } as unknown as RpcClient;
    await expect(chainFee(rpc, 1_000_000n, 3_000_000n)).rejects.toBeInstanceOf(GasPriceTooHigh);
    await expect(chainFee(rpc, 1_000_000n, 3_000_000n)).rejects.toThrow(/\(5 ugnot per 1,000 gas\).*\(3\)/);
    expect((await chainFee(rpc, 1_000_000n, 5_000_000n)).amount).toBe(6_000n);
    expect((await chainFee(rpc, 1_000_000n, null)).amount).toBe(6_000n);
  });

  it("reads the chain's price in the unit of the keeper's limit", async () => {
    const rpc = (json: string) => ({ abciQuery: async () => ({ data: new TextEncoder().encode(json), value: null, error: null, log: '' }) }) as unknown as RpcClient;
    const gp = await readGasPrice(rpc('{"gas":1000,"price":"5ugnot"}'));
    expect(gp && per1000(gp)).toBe(5_000_000n);
    expect(per1000({ gas: 400n, amount: 1n, denom: 'ugnot' })).toBe(2_500_000n);
    expect(await readGasPrice(rpc('nope'))).toBeNull();
  });
});
