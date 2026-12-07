/**
 * Gifts by amount ("tiers"): the creator sets the amounts and how many links
 * get each (10 × 1, 5 × 2, 1 × 7). On chain this is a sealed-mode campaign
 * (every link carries its own sealed amount) flagged with the "tiers"
 * option; only the way the amounts are chosen differs.
 *
 * The plan itself does not fit on chain (options are 64 chars), so it lives
 * in this browser until the links are made, and all remaining links are made
 * at once: from then on each amount is in its link's seal and comes back
 * with the links on any device.
 */
import { amountProblem, parseUnits } from './amount';
import { hasOption, MAX_LINKS_PER_CAMPAIGN, type Campaign, type CampaignMode } from './coo';

export const TIERS_OPTION = 'tiers';
/** Rows a plan may have. */
export const MAX_TIERS = 10;

/** One row as typed: an amount and how many links get it. */
export interface TierRow {
  amount: string;
  count: string;
}

export type TierTotals =
  | { ok: true; pot: bigint; count: number; amounts: bigint[] }
  /** tooMany: more links than a campaign holds (MAX_LINKS_PER_CAMPAIGN); the plan is not expanded. */
  | { ok: false; problem: 'empty' | 'amount' | 'count' | 'tooMany'; row: number; pot: bigint | null; count: number };

/**
 * Sum and expand a plan: amounts are listed biggest first, one per link.
 * A plan of more links than a campaign can hold is refused before it is
 * expanded (a typed count can be any size).
 */
export function tierTotals(rows: TierRow[], decimals: number): TierTotals {
  let pot = 0n;
  let count = 0;
  let bad: { problem: 'amount' | 'count' | 'tooMany'; row: number } | null = null;
  const parsed: { amount: bigint; count: number }[] = [];
  for (const [i, r] of rows.entries()) {
    const n = /^\d+$/.test(r.count.trim()) ? Number(r.count.trim()) : NaN;
    const a = amountProblem(r.amount, decimals) === null ? parseUnits(r.amount, decimals) : null;
    if (a === null) bad ??= { problem: 'amount', row: i };
    else if (!(n >= 1)) bad ??= { problem: 'count', row: i };
    else if (n > MAX_LINKS_PER_CAMPAIGN || count + n > MAX_LINKS_PER_CAMPAIGN) bad ??= { problem: 'tooMany', row: i };
    if (a !== null && n >= 1 && n <= MAX_LINKS_PER_CAMPAIGN) {
      parsed.push({ amount: a, count: n });
      pot += a * BigInt(n);
      count += n;
    }
  }
  if (rows.length === 0) return { ok: false, problem: 'empty', row: 0, pot: null, count: 0 };
  if (bad) return { ok: false, problem: bad.problem, row: bad.row, pot: null, count };
  const amounts = parsed.sort((x, y) => (x.amount > y.amount ? -1 : x.amount < y.amount ? 1 : 0)).flatMap((p) => Array<bigint>(p.count).fill(p.amount));
  return { ok: true, pot, count, amounts };
}

/** Links per amount, biggest first: [{ amount: 10, count: 1 }, …]. */
export function groupAmounts(amounts: bigint[]): { amount: bigint; count: number }[] {
  const m = new Map<bigint, number>();
  for (const a of amounts) m.set(a, (m.get(a) ?? 0) + 1);
  return [...m.entries()].sort((x, y) => (x[0] > y[0] ? -1 : 1)).map(([amount, count]) => ({ amount, count }));
}

export function isTiers(c: Pick<Campaign, 'mode' | 'options'>): boolean {
  return c.mode === 'sealed' && hasOption(c, TIERS_OPTION);
}

/** The kind of campaign people see: a sealed-mode campaign is lucky gifts, or gifts by amount when flagged. */
export type DisplayMode = Exclude<CampaignMode, 'sealed'> | 'tiers' | 'lucky';

export function displayMode(c: Pick<Campaign, 'mode' | 'options'>): DisplayMode {
  if (c.mode !== 'sealed') return c.mode;
  return isTiers(c) ? 'tiers' : 'lucky';
}

/** A plan kept as base units ("1000000") and counts. */
export interface StoredTier {
  amount: string;
  count: number;
}

export function toStoredTiers(rows: TierRow[], decimals: number): StoredTier[] {
  return rows.map((r) => ({ amount: parseUnits(r.amount, decimals).toString(), count: Number(r.count) }));
}
