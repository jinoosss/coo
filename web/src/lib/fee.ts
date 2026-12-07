/**
 * Transaction fees from the chain's gas price (`auth/gasprice`), shared by
 * the wallet signers: gasWanted × price × 1.2, rounded up.
 */
import { config } from '../config';
import { t } from '../i18n/core';
import { formatUnits } from './amount';
import { utf8Decode } from './bytes';
import { PRICE_DECIMALS } from './maxGasPrice';
import type { RpcClient } from './rpc';

export interface GasPrice {
  /** Gas units the price is quoted for, e.g. 1000n. */
  gas: bigint;
  /** Price of `gas` units, e.g. 1n. */
  amount: bigint;
  denom: string;
}

export interface Fee {
  amount: bigint;
  denom: string;
}

/** Headroom over the current gas price (it moves with block usage), in tenths. */
const MARGIN_TENTHS = 12n;

/** Parses the `auth/gasprice` JSON ({"gas":1000,"price":"1ugnot"}); null when malformed. */
export function parseGasPrice(json: string): GasPrice | null {
  try {
    const gp = JSON.parse(json) as { gas?: unknown; price?: unknown };
    const m = /^(\d+)([a-z][a-z0-9/]*)$/.exec(String(gp.price ?? ''));
    if (!m?.[1] || !m[2] || !/^\d+$/.test(String(gp.gas ?? ''))) return null;
    const gas = BigInt(String(gp.gas));
    if (gas <= 0n) return null;
    return { gas, amount: BigInt(m[1]), denom: m[2] };
  } catch {
    return null;
  }
}

/** gasWanted × price × 1.2, rounded up (at least 1). */
export function feeFor(gasWanted: bigint, gp: GasPrice): Fee {
  const div = gp.gas * 10n;
  const fee = (gasWanted * gp.amount * MARGIN_TENTHS + div - 1n) / div;
  return { amount: fee > 0n ? fee : 1n, denom: gp.denom };
}

/** The chain's price in ugnot per 1000 gas, scaled by 10^6 (rounded up): the unit of the site's and the keeper's limits. */
export function per1000(gp: GasPrice): bigint {
  const scaled = gp.amount * 1000n * 10n ** BigInt(PRICE_DECIMALS);
  return (scaled + gp.gas - 1n) / gp.gas;
}

/** Thrown when the chain's gas price is above the site's limit: nothing is sent. */
export class GasPriceTooHigh extends Error {
  constructor(price: GasPrice, max: bigint) {
    super(t('error.gasPriceHigh', { price: formatUnits(per1000(price), PRICE_DECIMALS), max: formatUnits(max, PRICE_DECIMALS) }));
    this.name = 'GasPriceTooHigh';
  }
}

/** Whether a gas price is within the limit (no limit: always). */
export function priceWithin(gp: GasPrice, max: bigint | null): boolean {
  return max === null || gp.denom !== 'ugnot' || per1000(gp) <= max;
}

/** The chain's current gas price (`auth/gasprice`); null when the answer is unusable. Throws when the node cannot be asked. */
export async function readGasPrice(rpc: Pick<RpcClient, 'abciQuery'>): Promise<GasPrice | null> {
  const q = await rpc.abciQuery('auth/gasprice');
  return !q.error && q.data ? parseGasPrice(utf8Decode(q.data)) : null;
}

/**
 * The fee for gasWanted at the chain's current gas price; throws when the
 * price cannot be read, or GasPriceTooHigh when it is above max (the
 * site's VITE_MAX_GAS_PRICE by default).
 */
export async function chainFee(rpc: RpcClient, gasWanted: bigint, max: bigint | null = config.maxGasPrice): Promise<Fee> {
  const gp = await readGasPrice(rpc);
  if (!gp) throw new Error('the chain did not return a usable gas price (auth/gasprice)');
  if (!priceWithin(gp, max)) throw new GasPriceTooHigh(gp, max!);
  return feeFor(gasWanted, gp);
}
