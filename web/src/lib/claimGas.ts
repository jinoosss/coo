/**
 * Gas for a self-claim (the recipient's own wallet sends Claim). The fee is
 * charged on gasWanted in full and a claim that runs out of gas still pays
 * it, so the limit comes from a simulation with a margin when the chain can
 * run one, else from fixed limits well over the measured costs.
 */
import type { Campaign } from './coo';
import { ChainError } from './errors';
import { type Simulator, withMargin } from './simulate';
import type { ContractCall } from './signer';
import { isOutOfGas, SimulatedOutOfGas } from './txGas';

/** What a claim may use in simulation. */
const SIM_LIMIT = 200_000_000;

/**
 * Without a simulation (e.g. an account that never sent a tx, whose key the
 * chain does not know yet). Measured (gno 4c8ca191a): ugnot fixed about
 * 22M, a sealed (lucky) gift about 30M; a GRC20 gift to an address that
 * never held the token adds about 20M and its balance storage. Self-claims
 * are never shared (those go through the gatekeeper).
 */
export function selfClaimFallbackGas(c: Pick<Campaign, 'asset' | 'mode'>): number {
  const sealed = c.mode === 'sealed';
  if (c.asset === 'ugnot') return sealed ? 50_000_000 : 40_000_000;
  return sealed ? 70_000_000 : 60_000_000;
}

/**
 * gasWanted for a self-claim: the simulated usage with a margin, or the
 * fallback. Throws when the simulation shows the realm would refuse the
 * claim or the claim running out of gas (no fee is spent on a claim bound
 * to fail).
 */
export async function selfClaimGas(sim: Simulator, call: ContractCall, c: Pick<Campaign, 'asset' | 'mode'>): Promise<{ gasWanted: number; simulated: boolean }> {
  const r = await sim([call], SIM_LIMIT);
  if (r?.ok) return { gasWanted: withMargin(r.gasUsed), simulated: true };
  if (isOutOfGas(r)) throw new SimulatedOutOfGas(SIM_LIMIT);
  if (r && r.failedMsg !== null) throw new ChainError(r.error, { log: r.log });
  return { gasWanted: selfClaimFallbackGas(c), simulated: false };
}
