/**
 * Shared QR campaigns built in several transactions.
 *
 * Gno locks each message's storage deposit up to the message's max_deposit,
 * or up to the chain's vm `default_deposit` when it names none, which is
 * what wallets send: 100 GNOT on gno.land, 1MB at 100 ugnot per byte. The
 * deposit is settled per message. A shared campaign stores one card-sized
 * claim slot per gift, written by CreateCampaign and by TopUp, so a large
 * one does not fit one message. It is built as CreateCampaign with a first
 * part of the gifts, then one TopUp per further part. The pot and the
 * service fees add up to exactly what one CreateCampaign would take
 * (campaign fee once, the link fee per gift).
 *
 * Measured on a local gnodev (gno 71169cb6e, 852-character cards): about 935
 * bytes per gift (the card plus about 85), about 36KB for the rest of a
 * CreateCampaign, 9KB more when a TopUp first goes over 500 gifts.
 */
import { utf8Decode } from './bytes';
import { cooCalls, MAX_LINKS_PER_CAMPAIGN, realmSpender, serviceFee, TOPUP_SLOT_GAS_PER_CHAR, topUpGas, type CooReader } from './coo';
import type { RpcClient } from './rpc';
import type { ContractCall, TxResult, WalletSigner } from './signer';
import { DEFAULT_TX_GAS_CAP } from './simulate';
import { sendSized, type TxPhase } from './txGas';

/** What one message may lock, and what a byte costs. */
export interface DepositBudget {
  /** ugnot one message may lock without a max_deposit (vm default_deposit). */
  deposit: bigint;
  /** ugnot per byte (vm storage_price). */
  price: bigint;
}

/** gno.land's defaults, used when the chain's parameters cannot be read. */
export const DEFAULT_DEPOSIT_BUDGET: DepositBudget = { deposit: 100_000_000n, price: 100n };

/** Bytes a gift's claim slot takes above its card (about 85 measured). */
export const SLOT_OVERHEAD_BYTES = 100;
/** Bytes of a message besides the claim slots (about 36KB measured for CreateCampaign, 9KB for a TopUp that re-shards). */
export const MESSAGE_BASE_BYTES = 40_000;
/** Share of the budget a part may use (10% headroom). */
const BUDGET_SHARE = 0.9;
/** Gas of a TopUp besides its claim slots, with headroom (coo.ts topUpGas). */
const TOPUP_BASE_GAS = 60_000_000;

/** The ugnot amount of a vm coin parameter (`"100000000ugnot"`), or null. */
export function parseCoinParam(raw: string): bigint | null {
  const m = /^"?(\d+)ugnot"?$/.exec(raw.trim());
  return m ? BigInt(m[1]!) : null;
}

/** The chain's deposit budget (vm default_deposit, storage_price); gno.land's defaults when unreadable. */
export async function depositBudget(rpc: Pick<RpcClient, 'abciQuery'>): Promise<DepositBudget> {
  const read = async (key: string): Promise<bigint | null> => {
    try {
      const q = await rpc.abciQuery(`params/vm:p:${key}`);
      return !q.error && q.data ? parseCoinParam(utf8Decode(q.data)) : null;
    } catch {
      return null;
    }
  };
  const [deposit, price] = await Promise.all([read('default_deposit'), read('storage_price')]);
  return {
    deposit: deposit !== null && deposit > 0n ? deposit : DEFAULT_DEPOSIT_BUDGET.deposit,
    price: price !== null && price > 0n ? price : DEFAULT_DEPOSIT_BUDGET.price,
  };
}

/**
 * The most gifts one message may add to a shared campaign: their claim
 * slots within 90% of the deposit budget, and (from the fallback gas rate)
 * within the per-transaction gas cap. 0 when not even one fits.
 */
export function maxGiftsPerMessage(cardLen: number, budget: DepositBudget, gasCap = DEFAULT_TX_GAS_CAP): number {
  if (cardLen <= 0) return MAX_LINKS_PER_CAMPAIGN; // no claim slots
  const bytes = Number(budget.deposit / budget.price);
  const byDeposit = Math.floor((Math.floor(bytes * BUDGET_SHARE) - MESSAGE_BASE_BYTES) / (cardLen + SLOT_OVERHEAD_BYTES));
  const byGas = Math.floor((gasCap - TOPUP_BASE_GAS) / (cardLen * TOPUP_SLOT_GAS_PER_CHAR));
  return Math.max(0, Math.min(MAX_LINKS_PER_CAMPAIGN, byDeposit, byGas));
}

/** total gifts in as few parts of at most perMessage as possible, as even as possible (bigger parts first). */
export function splitGifts(total: number, perMessage: number): number[] {
  if (total <= 0) return [];
  if (perMessage <= 0) throw new Error('no gift fits one message');
  const parts = Math.ceil(total / perMessage);
  const base = Math.floor(total / parts);
  const extra = total % parts;
  return Array.from({ length: parts }, (_, i) => base + (i < extra ? 1 : 0));
}

/** The gifts a shared campaign still lacks against the total the creator asked for (0 when none). */
export function missingGifts(target: number | null, maxClaims: number): number {
  return target !== null && target > maxClaims ? target - maxClaims : 0;
}

/**
 * Adds parts of gifts to a shared campaign, one TopUp transaction per part
 * (with its own Approve for a token gift), each sized by simulation and
 * waited for before the next. The campaign and the realm's fees are read
 * again before each part. Stops at the first refusal or failure: the parts
 * before it are on chain, so the campaign then holds fewer gifts than asked
 * (missingGifts tells how many).
 */
export async function topUpParts(o: {
  signer: WalletSigner;
  rpc: RpcClient;
  reader: CooReader;
  realm: string;
  id: string;
  parts: number[];
  /** Each transaction's progress: its index (from 0), the count, and its phase (sendSized). */
  onStep?: (i: number, n: number, phase: TxPhase | 'done', tx?: TxResult) => void;
  /** How a transaction is sent (sendSized: gas by simulation, then wait for its block). */
  send?: (calls: ContractCall[], fallbackGas: number, onPhase: (phase: TxPhase, tx?: TxResult) => void) => Promise<TxResult | void>;
}): Promise<void> {
  const send = o.send ?? ((calls: ContractCall[], gas: number, onPhase: (phase: TxPhase, tx?: TxResult) => void) => sendSized(o.signer, o.rpc, calls, gas, onPhase));
  for (const [i, part] of o.parts.entries()) {
    o.onStep?.(i, o.parts.length, 'preparing');
    const [c, cfg] = await Promise.all([o.reader.campaign(o.id), o.reader.config()]);
    if (!c) throw new Error(`campaign ${o.id} not found`);
    const calls = cooCalls.topUp(o.realm, realmSpender(o.realm, cfg.address), c, part, BigInt(part) * c.amountPerClaim, serviceFee(cfg, part, false));
    const tx = await send(calls, topUpGas(c, part), (phase, sent) => o.onStep?.(i, o.parts.length, phase, sent));
    o.onStep?.(i, o.parts.length, 'done', tx ?? undefined);
  }
}
