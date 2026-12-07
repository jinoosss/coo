import { describe, expect, it } from 'vitest';

import { simulationTx, type SimResult } from './simulate';
import { sizeGas, waitForHeight } from './txGas';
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
