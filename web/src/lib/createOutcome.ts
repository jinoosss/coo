/**
 * How a CreateCampaign attempt ended, as the create form sees it. Once the
 * wallet has a transaction for the campaign (or may have broadcast one),
 * the form never sends another: a second press could create the campaign
 * twice. The new campaign is found by its id in the transaction result, or
 * by the key nonce the form gave it among the creator's newest campaigns.
 */
import { parseTxNumber } from './coo';
import { TxOutcomeUnknown } from './errors';
import type { TxResult } from './signer';

export type CreateOutcome =
  /** Nothing was sent (refused before or by the wallet, or failed on chain): the form may start again. */
  | { kind: 'open' }
  /** The campaign exists: its id. */
  | { kind: 'created'; id: string; hash: string | null }
  /** The transaction was (or may have been) sent, but the campaign was not found: the form stays locked. */
  | { kind: 'unknown'; hash: string | null };

/** Whether the form may send a CreateCampaign: only while nothing was sent. */
export function canStart(o: CreateOutcome | null): boolean {
  return o === null || o.kind === 'open';
}

/** Whether an error of the wallet leaves the transaction possibly on chain. */
export function mayHaveLanded(e: unknown): boolean {
  return e instanceof TxOutcomeUnknown;
}

/** Lookups by nonce: about 30 seconds, for a node that trails the one the transaction went to. */
export const FIND_TRIES = 20;
export const FIND_EVERY_MS = 1500;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Looks the campaign up with find (by key nonce) until it shows, at most
 * tries times. A failed lookup counts as not found yet.
 */
export async function pollCreated(
  find: () => Promise<string | null>,
  opts: { tries?: number; everyMs?: number; wait?: (ms: number) => Promise<void> } = {},
): Promise<string | null> {
  const tries = opts.tries ?? FIND_TRIES;
  const wait = opts.wait ?? sleep;
  for (let i = 0; i < tries; i++) {
    if (i > 0) await wait(opts.everyMs ?? FIND_EVERY_MS);
    try {
      const id = await find();
      if (id) return id;
    } catch {
      // a flaky read: try again
    }
  }
  return null;
}

/**
 * The outcome of one attempt: sent is the wallet's result (null when it
 * threw error). A result with a hash locks the form whatever follows; an
 * error that may hide a broadcast transaction looks the campaign up first.
 */
export async function settleCreate(o: {
  sent: TxResult | null;
  error?: unknown;
  find: () => Promise<string | null>;
  tries?: number;
  everyMs?: number;
  wait?: (ms: number) => Promise<void>;
}): Promise<CreateOutcome> {
  const poll = () => pollCreated(o.find, { ...(o.tries !== undefined ? { tries: o.tries } : {}), ...(o.everyMs !== undefined ? { everyMs: o.everyMs } : {}), ...(o.wait ? { wait: o.wait } : {}) });
  if (o.sent) {
    const id = parseTxNumber(o.sent.data) ?? (await poll());
    return id ? { kind: 'created', id, hash: o.sent.hash } : { kind: 'unknown', hash: o.sent.hash };
  }
  if (!mayHaveLanded(o.error)) return { kind: 'open' };
  const hash = (o.error as TxOutcomeUnknown).txHash ?? null;
  const id = await poll();
  return id ? { kind: 'created', id, hash } : { kind: 'unknown', hash };
}
