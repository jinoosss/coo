import { describe, expect, it } from 'vitest';

import { addLinksGas, cooCalls } from './coo';
import { simulationTx, type SimResult } from './simulate';
import { SimulatedOutOfGas, sizeChunk, sizeGas, waitForHeight } from './txGas';
import type { ContractCall } from './signer';

const create: ContractCall = { pkgPath: 'gno.land/r/jinoosss/coo', func: 'CreateCampaign', args: ['t'], send: '1000035ugnot' };

describe('transaction gas', () => {
  it('asks for the simulated usage with a margin, within the cap', async () => {
    const seen: { calls: ContractCall[]; gas: number }[] = [];
    const sim = async (calls: ContractCall[], gas: number): Promise<SimResult> => (seen.push({ calls, gas }), { ok: true, gasUsed: 20_000_000, data: '' });
    expect(await sizeGas(sim, [create], 1_500_000_000, 50_000_000)).toEqual({ gasWanted: 27_000_000, simulated: true });
    // The simulation runs the very calls sent, under the cap.
    expect(seen).toEqual([{ calls: [create], gas: 1_500_000_000 }]);
    expect((await sizeGas(async () => ({ ok: true, gasUsed: 1_400_000_000, data: '' }), [create], 1_500_000_000, 1)).gasWanted).toBe(1_500_000_000);
  });

  it('falls back when the chain cannot simulate, within the cap', async () => {
    const failAround: SimResult = { ok: false, gasUsed: 0, error: 'PubKey not found', type: '/std.InvalidPubKeyError', log: '', failedMsg: null };
    expect(await sizeGas(async () => failAround, [create], 1_500_000_000, 90_000_000)).toEqual({ gasWanted: 90_000_000, simulated: false });
    expect(await sizeGas(async () => null, [create], 60_000_000, 90_000_000)).toEqual({ gasWanted: 60_000_000, simulated: false });
  });

  it('never falls back when the simulation runs out of gas under the cap', async () => {
    const outOfGas: SimResult = { ok: false, gasUsed: 1_500_000_000, error: 'out of gas', type: '/std.OutOfGasError', log: '', failedMsg: null };
    const err = await sizeGas(async () => outOfGas, [create], 1_500_000_000, 50_000_000).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SimulatedOutOfGas);
    expect((err as Error).message).toBe('This transaction needs more gas than one transaction may use (1500M gas). Nothing was sent.');
    // Also when the node names the message it ran out in.
    await expect(sizeGas(async () => ({ ...outOfGas, failedMsg: 0 }), [create], 1_500_000_000, 50_000_000)).rejects.toBeInstanceOf(SimulatedOutOfGas);
  });

  it('stops before the wallet when the realm refuses', async () => {
    const refused: SimResult = { ok: false, gasUsed: 1, error: 'VM panic: coo: invalid_argument: card length changed: the realm now uses 400 chars per card, not 852', type: '/abci.StringError', log: '', failedMsg: 0 };
    await expect(sizeGas(async () => refused, [create], 1_500_000_000, 50_000_000)).rejects.toThrow(/card length changed/);
  });

  it('simulates the coins the call attaches', () => {
    expect(new TextDecoder().decode(simulationTx('g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5', [create], 1))).toContain('1000035ugnot');
  });

  it('waits until the node has the block', async () => {
    let h = 9;
    const rpc = { latestHeight: async () => h++ };
    expect(await waitForHeight(rpc, '11', { everyMs: 0 })).toBe(true);
    expect(h).toBe(12);
    expect(await waitForHeight({ latestHeight: async () => 1 }, '5', { tries: 3, everyMs: 0 })).toBe(false);
    expect(await waitForHeight({ latestHeight: async () => 1 }, '')).toBe(false);
  });
});

describe('batched transactions', () => {
  const REALM = 'gno.land/r/jinoosss/coo';
  const entries = Array.from({ length: 100 }, (_, i) => `${i.toString(16).padStart(64, '0')}`);
  const build = (k: number) => [cooCalls.addLinks(REALM, '7', entries.slice(0, k))];
  const count = (calls: ContractCall[]) => calls[0]!.args[1]!.split(',').length;
  /** A chain where every link costs perLink gas; over the cap the tx runs out of gas. */
  const chain = (perLink: number) => {
    const tried: number[] = [];
    const sim = async (calls: ContractCall[], cap: number): Promise<SimResult> => {
      const n = count(calls);
      tried.push(n);
      const used = 10_000_000 + n * perLink;
      return used > cap ? { ok: false, gasUsed: cap, error: 'out of gas', type: '/std.OutOfGasError', log: '', failedMsg: null } : { ok: true, gasUsed: used, data: '' };
    };
    return { sim, tried };
  };

  it('sends every item when they fit', async () => {
    const { sim, tried } = chain(1_000_000);
    const p = await sizeChunk(sim, build, 100, 1_500_000_000, (k) => addLinksGas(k, 400));
    expect(p).toMatchObject({ count: 100, simulated: true, gasWanted: Math.ceil(110_000_000 * 1.25) + 2_000_000 });
    expect(count(p.calls)).toBe(100);
    expect(tried).toEqual([100]);
  });

  it('halves the batch while the simulation runs out of gas', async () => {
    const { sim, tried } = chain(20_000_000);
    const p = await sizeChunk(sim, build, 100, 1_500_000_000, (k) => addLinksGas(k, 400));
    expect(tried).toEqual([100, 50]);
    expect(p).toMatchObject({ count: 50, simulated: true });
    expect(count(p.calls)).toBe(50);
  });

  it('gives up when a single item runs out of gas', async () => {
    const { sim, tried } = chain(2_000_000_000);
    await expect(sizeChunk(sim, build, 5, 1_500_000_000, (k) => addLinksGas(k, 400))).rejects.toBeInstanceOf(SimulatedOutOfGas);
    expect(tried).toEqual([5, 3, 2, 1]);
  });

  it('uses the fallback for the whole batch when the chain cannot simulate', async () => {
    const p = await sizeChunk(async () => null, build, 40, 1_500_000_000, (k) => addLinksGas(k, 400));
    expect(p).toMatchObject({ count: 40, simulated: false, gasWanted: addLinksGas(40, 400) });
  });

  it('stops when the realm refuses', async () => {
    const refused: SimResult = { ok: false, gasUsed: 1, error: 'VM panic: coo: invalid_argument: bad entry', type: '/abci.StringError', log: '', failedMsg: 0 };
    await expect(sizeChunk(async () => refused, build, 10, 1_500_000_000, () => 1)).rejects.toThrow(/bad entry/);
  });
});
