/**
 * Whether the site's keeper relays claims right now. The keeper publishes
 * its own view (GET /v1/config "relay", GET /v1/status):
 *
 *   { ready, reason: "" | no_keeper_role | gas_price_high | low_balance | paused,
 *     keeperRole, roleCheckedAt, gasPrice, maxGasPrice, gasCheckedAt }
 *
 * with prices in ugnot per 1000 gas as decimal strings ("0" max = no cap)
 * and times in unix seconds. The web checks what it can itself: the
 * keeper's role on the realm (IsKeeper) and the chain's gas price against
 * the keeper's limit. When the two disagree, the stricter one wins: any
 * side that says "not ready" makes it not ready. A keeper that publishes no
 * status (an older keeper) is taken as ready unless the web's own checks
 * say otherwise.
 */
import { PRICE_DECIMALS } from './maxGasPrice';

/** Why a keeper is not relaying, the most serious first. */
export const RELAY_REASONS = ['no_keeper_role', 'paused', 'low_balance', 'gas_price_high'] as const;
export type RelayReason = (typeof RELAY_REASONS)[number];

export interface RelayStatus {
  ready: boolean;
  /** '' when ready; a reason the web does not know reads as 'paused'. */
  reason: RelayReason | '';
  keeperRole: boolean;
  roleCheckedAt: number;
  /** ugnot per 1000 gas scaled by 10^6 (maxGasPrice.ts), as the keeper last read it; null when unknown. */
  gasPrice: bigint | null;
  /** The keeper's gas price limit, same unit; null when it has none. */
  maxGasPrice: bigint | null;
  gasCheckedAt: number;
}

const isReason = (v: unknown): v is RelayReason => typeof v === 'string' && (RELAY_REASONS as readonly string[]).includes(v);

/** A decimal price string scaled by 10^6 (extra decimals rounded up); null when not a decimal. */
export function parsePrice(v: unknown): bigint | null {
  const s = typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
  const m = /^(\d{1,24})(?:\.(\d{1,30}))?$/.exec(s);
  if (!m) return null;
  const frac = m[2] ?? '';
  const kept = frac.slice(0, PRICE_DECIMALS).padEnd(PRICE_DECIMALS, '0');
  const n = BigInt(m[1]!) * 10n ** BigInt(PRICE_DECIMALS) + BigInt(kept);
  return /[1-9]/.test(frac.slice(PRICE_DECIMALS)) ? n + 1n : n;
}

const unix = (v: unknown): number => {
  const n = Number(typeof v === 'string' || typeof v === 'number' ? v : NaN);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

/** The keeper's relay status from its JSON; null when absent or malformed (read as ready). */
export function parseRelayStatus(raw: unknown): RelayStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.ready !== 'boolean') return null;
  const reason: RelayReason | '' = r.ready ? '' : isReason(r.reason) ? r.reason : 'paused';
  const max = parsePrice(r.maxGasPrice);
  return {
    ready: r.ready,
    reason,
    keeperRole: r.keeperRole !== false,
    roleCheckedAt: unix(r.roleCheckedAt),
    gasPrice: parsePrice(r.gasPrice),
    maxGasPrice: max && max > 0n ? max : null,
    gasCheckedAt: unix(r.gasCheckedAt),
  };
}

/** What the web found itself; null where it could not tell. */
export interface OwnRelayCheck {
  /** IsKeeper(keeper address) on the realm. */
  keeperRole: boolean | null;
  /** The chain's gas price (fee.ts per1000), when it is quoted in ugnot. */
  gasPrice: bigint | null;
}

export interface RelayView {
  ready: boolean;
  /** The most serious reason any side gives; '' when ready. */
  reason: RelayReason | '';
  /** The keeper published a status (an older keeper does not). */
  known: boolean;
  /** The gas price to show (the web's own reading, else the keeper's) and the keeper's limit. */
  gasPrice: bigint | null;
  maxGasPrice: bigint | null;
}

/** The keeper's status and the web's own checks, the stricter side winning. */
export function relayView(status: RelayStatus | null, own: OwnRelayCheck): RelayView {
  const reasons = new Set<RelayReason>();
  if (status && !status.ready && status.reason) reasons.add(status.reason);
  if (status?.keeperRole === false || own.keeperRole === false) reasons.add('no_keeper_role');
  const max = status?.maxGasPrice ?? null;
  if (max !== null && own.gasPrice !== null && own.gasPrice > max) reasons.add('gas_price_high');
  const reason = RELAY_REASONS.find((r) => reasons.has(r)) ?? '';
  return { ready: reason === '', reason, known: status !== null, gasPrice: own.gasPrice ?? status?.gasPrice ?? null, maxGasPrice: max };
}
