/**
 * Coo realm errors look like `coo: <code>: <detail>` and may be embedded in a
 * longer VM log (quoted or followed by a stack).
 */
import { getLang, has, t, type MessageKey } from '../i18n/core';
import { formatUnits } from './amount';
import { RELAY_REASONS, type RelayReason } from './relay';
import { cleanLine } from './text';

const REALM_ERROR_RE = /coo: ([a-z][a-z0-9_]*)(?::[ \t]*([^\n"\\]*))?/;

export function parseRealmError(message: string): { code: string; detail: string } | null {
  const m = REALM_ERROR_RE.exec(message);
  if (!m || !m[1]) return null;
  return { code: m[1], detail: (m[2] ?? '').trim() };
}

/** Error raised by chain interactions (RPC failure, query error, failed tx). */
export class ChainError extends Error {
  readonly log: string;
  readonly txHash?: string;
  constructor(message: string, opts: { log?: string; txHash?: string; cause?: unknown } = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'ChainError';
    this.log = opts.log ?? '';
    if (opts.txHash) this.txHash = opts.txHash;
  }
}

/**
 * The wallet may have broadcast a transaction but did not say how it ended:
 * it failed while the transaction was on its way, or answered without a
 * hash. Sending the same transaction again could run it twice.
 */
export class TxOutcomeUnknown extends Error {
  readonly txHash?: string;
  constructor(message: string, opts: { txHash?: string; cause?: unknown } = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'TxOutcomeUnknown';
    if (opts.txHash) this.txHash = opts.txHash;
  }
}

/** Translated message for a realm or keeper error code, if there is one. */
function friendly(code: string): string | undefined {
  const key = `error.${code}`;
  return has(key) ? t(key) : undefined;
}

/** Keeper errors carry a code; KeeperError lives in keeper.ts (kept import-free here). */
function codeOf(e: Error): string | undefined {
  return e.name === 'KeeperError' ? (e as Error & { code?: string }).code : undefined;
}

/** relay_paused: why the keeper is not relaying, when it says. */
function reasonOf(e: Error): string {
  const r = (e as Error & { reason?: unknown }).reason;
  return typeof r === 'string' ? r : '';
}

const RELAY_REASON_TEXT: Record<RelayReason, MessageKey> = {
  no_keeper_role: 'relay.reason.no_keeper_role',
  paused: 'relay.reason.paused',
  low_balance: 'relay.reason.low_balance',
  gas_price_high: 'relay.reason.gas_price_high',
};

/** Why a keeper is not relaying claims, in plain words. */
export function relayReasonText(reason: RelayReason): string {
  return t(RELAY_REASON_TEXT[reason]);
}

/** The keeper API's error codes the app has words for (keeper interface, "Errors"). */
const KEEPER_CODES = new Set([
  'invalid_argument',
  'bad_signature',
  'unauthorized',
  'challenge_failed',
  'not_found',
  'already_claimed',
  'claim_in_progress',
  'inactive',
  'fee_too_low',
  'asset_not_served',
  'rate_limited',
  'halted',
  'keeper_low_balance',
  'relay_paused',
]);

/**
 * A shared QR that took its claims of the hour (realm sharedClaimsPerHour):
 * the realm says `rate_limited: this shared link took its N claims of the
 * hour; try again after <unix seconds>`. The keeper also uses rate_limited
 * for its own request and per-network limits, whose text never names the
 * hour.
 */
const HOURLY_RE = /\bhour/i;
const RETRY_AFTER_RE = /try again after (\d{9,12})\b/;

/** The hourly-limit message, with the time claims open again when the text gives it. */
function hourlyLimit(text: string): string {
  const after = RETRY_AFTER_RE.exec(text);
  if (!after) return t('error.hourlyLimit');
  const time = new Date(Number(after[1]) * 1000).toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit' });
  return t('error.hourlyLimitUntil', { time });
}

/** Longest piece of keeper text shown (chain_error and unavailable only). */
export const KEEPER_DETAIL_MAX = 160;

/** Keeper text as shown: one line, without control or bidirectional characters, cut short. */
function keeperDetail(text: string): string {
  const line = cleanLine(text).replace(/\s+/g, ' ').trim();
  return line.length > KEEPER_DETAIL_MAX ? `${line.slice(0, KEEPER_DETAIL_MAX - 1)}…` : line;
}

/**
 * What a keeper error says. The keeper is a server the site does not
 * control, so its own words are shown only where they carry what the app
 * cannot know (the chain's answer, why it is unreachable), cleaned and
 * short; every other code gets the app's own words, and a code the app does
 * not know gets a generic message.
 */
function describeKeeperError(code: string, message: string, reason = ''): string {
  // Relaying is off for the whole keeper (no role, gas price, funds, paused), not just this campaign.
  if (code === 'relay_paused' && (RELAY_REASONS as readonly string[]).includes(reason)) return t('error.relayPausedReason', { why: relayReasonText(reason as RelayReason) });
  if (code === 'rate_limited' && HOURLY_RE.test(message)) return hourlyLimit(message);
  if (code === 'chain_error' || code === 'unavailable') {
    const realm = parseRealmError(message);
    if (realm?.code === 'rate_limited') return hourlyLimit(realm.detail);
    const base = (realm && KEEPER_CODES.has(realm.code) ? friendly(realm.code) : undefined) ?? t(code === 'chain_error' ? 'error.chain_error' : 'error.unavailable');
    const detail = keeperDetail(message);
    return detail ? `${base} (${detail})` : base;
  }
  if (KEEPER_CODES.has(code)) return friendly(code)!;
  return t('error.keeperOther', { code: /^[a-z][a-z0-9_]{0,39}$/.test(code) ? code : '?' });
}

/** The chain refuses a transaction storing more than its default deposit covers (a message without max_deposit). */
const DEPOSIT_CAP_RE = /not enough deposit to cover the storage usage: requires (\d+)ugnot/;

/** CreateCampaign's refusal when the realm's card size is not the one the creator was quoted. */
const CARD_LEN_CHANGED_RE = /^card length changed: the realm now uses (\d+) chars per card, not (-?\d+)/;

/** CreateCampaign's refusal when the realm's claim fee is not the one the creator was quoted. */
const CLAIM_FEE_CHANGED_RE = /^claim fee changed: the realm now takes (\d+)ugnot per claim, not (-?\d+)/;

/** The realm's refusal of a card size outside 0 or min..max (`card length must be 0 or 40..4096`). */
const CARD_LEN_RANGE_RE = /^card length must be 0 or (\d+)\.\.(\d+)/;

/** The realm error in e (message or chain log), if any. */
function realmErrorOf(e: Error): { code: string; detail: string } | null {
  return parseRealmError(`${e.message}\n${e instanceof ChainError ? e.log : ''}`);
}

/** Whether e is the realm refusing a campaign because its card size changed (the quote must be refreshed). */
export function isCardLenChanged(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const parsed = realmErrorOf(e);
  return parsed?.code === 'invalid_argument' && CARD_LEN_CHANGED_RE.test(parsed.detail);
}

/** Whether e is the realm refusing a campaign because its claim fee changed (the quote must be refreshed). */
export function isClaimFeeChanged(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const parsed = realmErrorOf(e);
  return parsed?.code === 'invalid_argument' && CLAIM_FEE_CHANGED_RE.test(parsed.detail);
}

/** Human-readable message for any error thrown by the app's chain/keeper calls. */
export function describeError(e: unknown): string {
  if (e instanceof Error) {
    const keeperCode = codeOf(e);
    if (keeperCode !== undefined) return describeKeeperError(keeperCode, e.message, reasonOf(e));
    const deposit = DEPOSIT_CAP_RE.exec(`${e.message}\n${e instanceof ChainError ? e.log : ''}`);
    if (deposit) return t('error.depositCap', { gnot: formatUnits(BigInt(deposit[1]!), 6) });
    const parsed = realmErrorOf(e);
    const cardLen = parsed?.code === 'invalid_argument' ? CARD_LEN_CHANGED_RE.exec(parsed.detail) : null;
    if (cardLen) return t('error.cardLenChanged', { now: cardLen[1]!, was: cardLen[2]! });
    const cardRange = parsed?.code === 'invalid_argument' ? CARD_LEN_RANGE_RE.exec(parsed.detail) : null;
    if (cardRange) return t('error.cardLenRealm', { min: cardRange[1]!, max: cardRange[2]! });
    const claimFee = parsed?.code === 'invalid_argument' ? CLAIM_FEE_CHANGED_RE.exec(parsed.detail) : null;
    if (claimFee) return t('error.claimFeeChanged', { now: formatUnits(BigInt(claimFee[1]!), 6), was: formatUnits(BigInt(claimFee[2]!), 6) });
    // The realm's only rate_limited refusal: a shared QR's claims of the hour.
    if (parsed?.code === 'rate_limited') return hourlyLimit(parsed.detail);
    if (parsed) {
      const base = friendly(parsed.code);
      return base && parsed.detail ? `${base} (${parsed.detail})` : (base ?? `${parsed.code}: ${parsed.detail}`);
    }
    return e.message;
  }
  return String(e);
}
