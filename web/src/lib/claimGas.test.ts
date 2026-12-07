import { describe, expect, it } from 'vitest';

import { selfClaimFallbackGas, selfClaimGas } from './claimGas';
import type { SimResult } from './simulate';

const call = { pkgPath: 'gno.land/r/jinoosss/coo', func: 'Claim', args: ['7'] };
const fixed = { asset: 'ugnot', mode: 'fixed' as const };

describe('self-claim gas', () => {
  it('sizes the limit from a simulation with a margin', async () => {
    const sim = async (): Promise<SimResult> => ({ ok: true, gasUsed: 22_000_000, data: '(1000000 int64)' });
    expect(await selfClaimGas(sim, call, fixed)).toEqual({ gasWanted: Math.ceil(22_000_000 * 1.25) + 2_000_000, simulated: true });
  });

  it('refuses a claim the realm would refuse', async () => {
    const sim = async (): Promise<SimResult> => ({ ok: false, gasUsed: 9_000_000, error: 'VM panic: coo: already_claimed: link was already claimed', type: '/abci.StringError', log: '', failedMsg: 0 });
    await expect(selfClaimGas(sim, call, fixed)).rejects.toThrow(/already_claimed/);
  });

  it('refuses a claim that runs out of gas in simulation instead of falling back', async () => {
    const sim = async (): Promise<SimResult> => ({ ok: false, gasUsed: 200_000_000, error: 'out of gas', type: '/std.OutOfGasError', log: '', failedMsg: null });
    await expect(selfClaimGas(sim, call, fixed)).rejects.toThrow(/more gas than one transaction may use/);
  });

  it('falls back to fixed limits with headroom when it cannot simulate', async () => {
    const noKey = async (): Promise<SimResult> => ({ ok: false, gasUsed: 0, error: 'PubKey not found', type: '/std.InvalidPubKeyError', log: '', failedMsg: null });
    expect(await selfClaimGas(noKey, call, fixed)).toEqual({ gasWanted: 40_000_000, simulated: false });
    expect(await selfClaimGas(async () => null, call, { asset: 'gno.land/r/demo/foo', mode: 'sealed' })).toEqual({ gasWanted: 70_000_000, simulated: false });
    // Over the measured costs: ugnot fixed ~22M, sealed ~30M, first-time GRC20 recipient ~20M more.
    expect(selfClaimFallbackGas(fixed)).toBeGreaterThan(22_000_000 * 1.5);
    expect(selfClaimFallbackGas({ asset: 'ugnot', mode: 'sealed' })).toBeGreaterThan(30_000_000 * 1.5);
    expect(selfClaimFallbackGas({ asset: 'gno.land/r/demo/foo', mode: 'fixed' })).toBeGreaterThan(42_000_000);
  });
});
