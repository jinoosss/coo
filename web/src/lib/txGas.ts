/**
 * gasWanted for the wallet's transactions. The fee is charged on gasWanted
 * in full and a transaction that runs out of gas still pays it, so every
 * transaction is simulated first (`.app/simulate`, the same messages and
 * coins as the real one) and asks for the gas it used plus a margin
 * (simulate.ts withMargin), within the per-transaction cap. A simulation
 * that the realm refuses stops the transaction before the wallet is asked.
 *
 * An account whose public key neither the chain nor the wallet knows (one
 * that never sent a transaction) cannot be simulated: it gets the caller's
 * size-aware fallback (coo.ts *Gas helpers), also within the cap. A
 * simulation that runs out of gas under the cap never falls back: a fixed
 * limit at or below the cap would run out of gas too, and still pay its fee.
 */
import { t } from '../i18n/core';
import { ChainError } from './errors';
import type { RpcClient } from './rpc';
import type { ContractCall, TxResult, WalletSigner } from './signer';
import { simulate, txGasCap, withMargin, type SimResult, type Simulator } from './simulate';

export interface GasPlan {
  gasWanted: number;
  /** False when the fallback was used. */
  simulated: boolean;
}

/** Whether a simulation ran out of gas (an OutOfGasError, in a message or around them). */
export function isOutOfGas(r: SimResult | null): boolean {
  return !!r && !r.ok && /OutOfGas/.test(r.type);
}

/** Thrown when a transaction needs more gas than one transaction may use: nothing is sent. */
export class SimulatedOutOfGas extends Error {
  constructor(readonly cap: number) {
    super(t('error.simOutOfGas', { cap: `${Math.floor(cap / 1_000_000)}M` }));
    this.name = 'SimulatedOutOfGas';
  }
}

/**
 * The plan a simulation result r (run under cap) gives: its usage with a
 * margin, or fallback when the chain could not run it, both at most cap.
 * Throws SimulatedOutOfGas when it ran out of gas, and a ChainError when the
 * realm refused one of the calls (nothing is sent, no fee is spent).
 */
export function gasPlanOf(r: SimResult | null, cap: number, fallback: number): GasPlan {
  if (r?.ok) return { gasWanted: Math.min(cap, withMargin(r.gasUsed)), simulated: true };
  if (isOutOfGas(r)) throw new SimulatedOutOfGas(cap);
  if (r && r.failedMsg !== null) throw new ChainError(r.error, { log: r.log });
  return { gasWanted: Math.min(cap, Math.max(1, Math.ceil(fallback))), simulated: false };
}

/**
 * The gasWanted for calls: the simulated usage with a margin, or fallback,
 * both at most cap. Throws when the simulation shows the realm refusing one
 * of the calls or running out of gas (nothing is sent, no fee is spent).
 */
export async function sizeGas(sim: Simulator, calls: ContractCall[], cap: number, fallback: number): Promise<GasPlan> {
  return gasPlanOf(await sim(calls, cap), cap, fallback);
}

export interface ChunkPlan extends GasPlan {
  /** Items the transaction carries. */
  count: number;
  calls: ContractCall[];
}

/**
 * Sizes the next transaction of a batch: build(k) makes the calls carrying
 * the first k of n items. It tries all n, and halves k each time the
 * simulation runs out of gas under the cap; a single item that still does
 * not fit throws SimulatedOutOfGas. fallback(k) is the limit when the chain
 * cannot simulate. Like sizeGas, a refusal by the realm throws.
 */
export async function sizeChunk(
  sim: Simulator,
  build: (k: number) => ContractCall[],
  n: number,
  cap: number,
  fallback: (k: number) => number,
): Promise<ChunkPlan> {
  let k = Math.max(1, Math.floor(n));
  for (;;) {
    const calls = build(k);
    const r = await sim(calls, cap);
    if (isOutOfGas(r) && k > 1) {
      k = Math.ceil(k / 2);
      continue;
    }
    return { ...gasPlanOf(r, cap, fallback(k)), count: k, calls };
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Waits (a few seconds at most) until the app's RPC node has the block a
 * transaction landed in: the wallet may have sent it through another node,
 * and reads or simulations right after it must see its effects.
 */
export async function waitForHeight(rpc: Pick<RpcClient, 'latestHeight'>, height: string | number | undefined, opts: { tries?: number; everyMs?: number } = {}): Promise<boolean> {
  const h = Number(height);
  if (!Number.isSafeInteger(h) || h <= 0) return false;
  const tries = opts.tries ?? 16;
  for (let i = 0; i < tries; i++) {
    if (i > 0) await sleep(opts.everyMs ?? 500);
    try {
      if ((await rpc.latestHeight()) >= h) return true;
    } catch {
      // a flaky read: try again
    }
  }
  return false;
}

/** A simulator of the signer's transactions on rpc (null when the node cannot be asked). */
export async function signerSimulator(signer: WalletSigner, rpc: RpcClient): Promise<Simulator> {
  const me = await signer.getAddress();
  const pub = (await signer.publicKey?.()) ?? null;
  return (calls, gas) => simulate(rpc, me, calls, gas, pub).catch(() => null);
}

/** Where a transaction is: being sized, waiting for the wallet, waiting for its block. */
export type TxPhase = 'preparing' | 'wallet' | 'confirming';

/** Time for a page to show that the wallet is about to ask, before it does. */
export const ANNOUNCE_MS = 300;

/** Lets the page show a step's new state (e.g. "check Adena") before the wallet opens. */
export function announce(ms = ANNOUNCE_MS): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Sends calls in one transaction from signer, gas sized by simulation
 * (fallback when it cannot be simulated), and waits until rpc has its block.
 * onPhase follows it; with it, the wallet is asked only after the page has
 * had a moment to say so.
 */
export async function sendSized(
  signer: WalletSigner,
  rpc: RpcClient,
  calls: ContractCall[],
  fallback: number,
  onPhase?: (phase: TxPhase, tx?: TxResult) => void,
): Promise<TxResult> {
  return (await sendChunk(signer, rpc, () => calls, 1, () => fallback, onPhase)).tx;
}

/**
 * Sends the next transaction of a batch of n items (see sizeChunk): as many
 * of them as fit, gas sized by simulation, and waits until rpc has its
 * block. Returns the transaction and how many items it carried.
 */
export async function sendChunk(
  signer: WalletSigner,
  rpc: RpcClient,
  build: (k: number) => ContractCall[],
  n: number,
  fallback: (k: number) => number,
  onPhase?: (phase: TxPhase, tx?: TxResult) => void,
): Promise<{ tx: TxResult; count: number }> {
  onPhase?.('preparing');
  const [sim, cap] = await Promise.all([signerSimulator(signer, rpc), txGasCap(rpc)]);
  const plan = await sizeChunk(sim, build, n, cap, fallback);
  if (onPhase) {
    onPhase('wallet');
    await announce();
  }
  const tx = await signer.callMany(plan.calls, { gasWanted: plan.gasWanted });
  onPhase?.('confirming', tx);
  await waitForHeight(rpc, tx.height);
  return { tx, count: plan.count };
}
