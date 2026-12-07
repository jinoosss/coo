/**
 * Ending a campaign: Close (refunds the unclaimed gifts to the creator) and
 * Purge (deletes its link storage page by page; the storage deposit goes to
 * the signer). Both are the creator's, and the web sends them together in
 * as few transactions as it can: Close and every Purge page that fits under
 * the per-transaction gas cap, sized by simulation.
 *
 * A Purge after the campaign is fully purged fails (`inactive`) and would
 * revert the whole transaction, Close included, so the number of pages is
 * never guessed: the simulation says where the storage runs out. Purge is
 * resumable: when a transaction fails or the cap stops it short, the next
 * plan starts from what is left.
 */
import { type Campaign, CLOSE_GAS, cooCalls, PURGE_GAS } from './coo';
import { ChainError } from './errors';
import { type Simulator, withMargin } from './simulate';
import type { ContractCall } from './signer';

/** The realm deletes at most this many storage entries per Purge call. */
export const PURGE_PER_CALL = 100;

/** Transactions the web sends at most to end one campaign (a 10k-link campaign needs about 7 Purge pages). */
export const MAX_RETIRE_TXS = 12;

/**
 * Upper bound of the storage entries a campaign leaves to Purge: link
 * buckets (at most 256: resharding replaces the shallower ones) and
 * claimant sets (at most 32), one card group per 16 links, and for a
 * shared campaign one claim-slot group per 16 gifts.
 */
export function purgeEntriesBound(c: Pick<Campaign, 'linkCount' | 'maxClaims' | 'mode'>): number {
  return 288 + Math.ceil(c.linkCount / 16) + (c.mode === 'shared' ? Math.ceil(c.maxClaims / 16) : 0);
}

/**
 * Gas for one Purge page deleting up to `entries` entries when it cannot be
 * simulated: 20M + 1.4M per entry, PURGE_GAS (160M) for a full page of 100
 * (101-140M measured).
 */
export function purgePageGas(entries: number): number {
  return Math.min(PURGE_GAS, 20_000_000 + 1_400_000 * Math.max(entries, 1));
}

export interface RetirePlan {
  calls: ContractCall[];
  gasWanted: number;
  /** Purge pages in calls. */
  purges: number;
  /** Whether the last Purge deletes the rest (known from simulation only). */
  done: boolean;
  simulated: boolean;
}

/**
 * The next transaction to end campaign c (not yet purged): Close when it is
 * still open, then as many Purge pages as the storage needs and cap allows.
 * Without a simulation, one page with fixed limits. Throws when the realm
 * would refuse the calls (e.g. the signer is not the creator).
 */
export async function planRetire(
  c: Pick<Campaign, 'id' | 'closed' | 'purged' | 'linkCount' | 'maxClaims' | 'mode'>,
  realm: string,
  cap: number,
  sim: Simulator,
): Promise<RetirePlan> {
  const head: ContractCall[] = c.closed ? [] : [cooCalls.close(realm, c.id)];
  const purge = cooCalls.purge(realm, c.id);
  const entries = purgeEntriesBound(c);
  const fixed = head.length ? CLOSE_GAS : 0;
  const page = purgePageGas(entries);
  const fit = Math.max(1, Math.floor((cap - fixed) / page));
  let k = Math.min(Math.max(1, Math.ceil(entries / PURGE_PER_CALL)), fit);

  for (let attempt = 0; attempt < 6; attempt++) {
    const calls = [...head, ...Array.from({ length: k }, () => purge)];
    const r = await sim(calls, cap);
    if (!r) break;
    if (r.ok) {
      return { calls, gasWanted: Math.min(cap, withMargin(r.gasUsed)), purges: k, done: /\(true bool\)\s*$/.test(r.data), simulated: true };
    }
    if (r.failedMsg !== null) {
      const ranPurges = r.failedMsg - head.length;
      // Storage ran out before this page: send the pages that succeeded.
      if (ranPurges >= 1 && /inactive/.test(r.error)) {
        k = ranPurges;
        continue;
      }
      throw new ChainError(r.error, { log: r.log });
    }
    // Over the cap: fewer pages.
    if (/OutOfGas/.test(r.type) && k > 1) {
      k = Math.ceil(k / 2);
      continue;
    }
    // Anything else (e.g. no public key on chain): no estimate.
    break;
  }
  return { calls: [...head, purge], gasWanted: fixed + page, purges: 1, done: false, simulated: false };
}
