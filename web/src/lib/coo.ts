/**
 * Coo realm client (gno.land/r/nym-pigeon999/rc2/coo): typed reads over vm/qeval, tx
 * builders, and the link-key scheme shared with the realm and the keeper.
 *
 * A link is `<origin>/c/<campaignId>#k=<base64url secret>`. The fragment never
 * leaves the browser. Claiming signs ClaimMessage with the link's ed25519 key
 * (the secret itself, or scrypt(PIN, secret) for PIN campaigns, see linkKeys.ts).
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { base64urlnopad } from '@scure/base';

import { formatUnits, parseUnits, tokenRealm, type AssetInfo } from './amount';
import { fromHex, toHex, utf8Encode } from './bytes';
import { packageAddress } from './keys';
import type { RpcClient } from './rpc';
import type { ContractCall } from './signer';
import { withMargin } from './simulate';
import { cleanLine } from './text';
import { t } from '../i18n/core';

export const CLAIM_MESSAGE_VERSION = 'coo:claim:v1';
/** Realm limit per AddLinks call. */
export const MAX_LINKS_PER_CALL = 200;
/** Links per AddLinks transaction sent by this app at most: each carries a message card (400 chars by default). See linksPerTx. */
export const LINKS_PER_TX = 100;
export const MAX_LINKS_PER_CAMPAIGN = 10_000;
/** Realm limit on a campaign title, in UTF-8 bytes (most non-Latin letters take 3). */
export const MAX_TITLE_LEN = 80;

/** A title's length as the realm counts it: UTF-8 bytes. */
export function titleBytes(title: string): number {
  return utf8Encode(title).length;
}
export const UGNOT_PER_GNOT = 1_000_000n;
export const DENOM = 'ugnot';

export type CampaignStatus = 'active' | 'paused' | 'expired' | 'closed';
export type CampaignMode = 'fixed' | 'sealed' | 'shared';

export interface Campaign {
  id: string;
  creator: string;
  title: string;
  asset: string;
  mode: CampaignMode;
  /** Client flags, comma separated (e.g. "pin"). */
  options: string;
  gatekeeper: string;
  pot: bigint;
  amountPerClaim: bigint;
  /** Message card size (chars) of every link; 0 = no cards. */
  cardLen: number;
  maxClaims: number;
  linkCount: number;
  revoked: number;
  claimed: number;
  claimedAmount: bigint;
  giftReserve: bigint;
  refundedGift: bigint;
  /** ugnot paid to the keeper that submits a claim, fixed at creation. */
  claimFee: bigint;
  /** ugnot of claim fees not paid yet (a self-claim pays none); Close refunds them. */
  feeReserve: bigint;
  /** ugnot of claim fees Close refunded to the creator. */
  refundedFee: bigint;
  /** Shared mode: start (unix seconds) and claim count of the current hourly claim window. */
  windowStart: number;
  windowClaims: number;
  createdAt: number;
  claimEnd: number;
  closedAt: number;
  paused: boolean;
  closed: boolean;
  purged: boolean;
  status: CampaignStatus;
}

export interface LinkState {
  pubKey: string;
  /** Sealed mode: 0 until claimed (the amount is sealed), then the amount paid. */
  amount: bigint;
  /** Sealed mode: commitment + encrypted amount (see seal.ts); "" otherwise. */
  sealed: string;
  claimed: boolean;
  revoked: boolean;
  shared: boolean;
  recipient: string;
  keeper: string;
  claimedAt: number;
}

export interface RealmConfig {
  realm: string;
  address: string;
  chainId: string;
  halted: boolean;
  openCreation: boolean;
  /** ugnot per CreateCampaign, paid to the Coo treasury. */
  campaignFee: bigint;
  /** ugnot per gift (maxClaims), paid to the Coo treasury. */
  linkFee: bigint;
  /** Message card size (chars) of new campaigns. */
  cardLen: number;
  /** ugnot per gift that new campaigns pay to the keeper submitting its claim (deposited by the creator). */
  claimFee: bigint;
  /** Claims a shared campaign takes per hour at most (rate_limited beyond). */
  sharedClaimsPerHour: number;
  feeCollector: string;
  campaigns: number;
  now: number;
}

export interface TokenInfo extends AssetInfo {
  balance: bigint;
  /** Allowance granted to the Coo realm. */
  allowance: bigint;
}

/** A keeper listed in the realm (KeepersJSON). */
export interface KeeperListing {
  address: string;
  url: string;
  registeredAt: number;
  /** Still holds the keeper role (a revoked keeper cannot gatekeep). */
  active: boolean;
}

/** Gifts held for open campaigns of one asset, against the realm's balance (ReservesJSON). */
export interface AssetReserve {
  asset: string;
  reserve: bigint;
  balance: bigint;
  solvent: boolean;
}

type Raw = Record<string, string | boolean>;

const str = (r: Raw, k: string) => String(r[k] ?? '');
const num = (r: Raw, k: string) => Number(r[k] ?? 0);
const big = (r: Raw, k: string) => BigInt(String(r[k] ?? '0'));

export function hasOption(c: Pick<Campaign, 'options'>, flag: string): boolean {
  return c.options.split(',').includes(flag);
}

function toCampaign(r: Raw): Campaign {
  return {
    id: str(r, 'id'),
    creator: str(r, 'creator'),
    // Shown to recipients: no control or bidi characters (cleanLine).
    title: cleanLine(str(r, 'title')),
    asset: str(r, 'asset'),
    mode: str(r, 'mode') as CampaignMode,
    options: str(r, 'options'),
    gatekeeper: str(r, 'gatekeeper'),
    pot: big(r, 'pot'),
    amountPerClaim: big(r, 'amountPerClaim'),
    cardLen: num(r, 'cardLen'),
    maxClaims: num(r, 'maxClaims'),
    linkCount: num(r, 'linkCount'),
    revoked: num(r, 'revoked'),
    claimed: num(r, 'claimed'),
    claimedAmount: big(r, 'claimedAmount'),
    giftReserve: big(r, 'giftReserve'),
    refundedGift: big(r, 'refundedGift'),
    claimFee: big(r, 'claimFee'),
    feeReserve: big(r, 'feeReserve'),
    refundedFee: big(r, 'refundedFee'),
    windowStart: num(r, 'windowStart'),
    windowClaims: num(r, 'windowClaims'),
    createdAt: num(r, 'createdAt'),
    claimEnd: num(r, 'claimEnd'),
    closedAt: num(r, 'closedAt'),
    paused: r.paused === true,
    closed: r.closed === true,
    purged: r.purged === true,
    status: str(r, 'status') as CampaignStatus,
  };
}

function toLink(r: Raw): LinkState {
  return {
    pubKey: str(r, 'pubKey'),
    amount: big(r, 'amount'),
    sealed: str(r, 'sealed'),
    claimed: r.claimed === true,
    revoked: r.revoked === true,
    shared: r.shared === true,
    recipient: str(r, 'recipient'),
    keeper: str(r, 'keeper'),
    claimedAt: num(r, 'claimedAt'),
  };
}

const q = (s: string) => JSON.stringify(s);

/** Registered, non-revoked links. */
export const activeLinks = (c: Campaign) => c.linkCount - c.revoked;

/** Typed reads of the Coo realm. */
export class CooReader {
  constructor(
    readonly rpc: RpcClient,
    readonly realm: string,
  ) {}

  private async json<T>(expr: string): Promise<T | null> {
    const s = await this.rpc.qeval(this.realm, expr);
    return s ? (JSON.parse(s) as T) : null;
  }

  async config(): Promise<RealmConfig> {
    const r = (await this.json<Raw>('ConfigJSON()'))!;
    return {
      realm: str(r, 'realm'),
      address: str(r, 'address'),
      chainId: str(r, 'chainId'),
      halted: r.halted === true,
      openCreation: r.openCreation === true,
      campaignFee: big(r, 'campaignFee'),
      linkFee: big(r, 'linkFee'),
      cardLen: num(r, 'cardLen'),
      claimFee: big(r, 'claimFee'),
      sharedClaimsPerHour: num(r, 'sharedClaimsPerHour'),
      feeCollector: str(r, 'feeCollector'),
      campaigns: num(r, 'campaigns'),
      now: num(r, 'now'),
    };
  }

  async canCreate(addr: string): Promise<boolean> {
    return (await this.rpc.qeval(this.realm, `CanCreate(${q(addr)})`)) === 'true';
  }

  /** Whether addr holds the keeper role (a shared campaign's gatekeeper must). */
  async isKeeper(addr: string): Promise<boolean> {
    return (await this.rpc.qeval(this.realm, `IsKeeper(${q(addr)})`)) === 'true';
  }

  /** Listed keepers in address order; pass the last address as after for the next page. */
  async keepers(after = '', limit = 100): Promise<KeeperListing[]> {
    return ((await this.json<Raw[]>(`KeepersJSON(${q(after)}, ${limit})`)) ?? []).map((r) => ({
      address: str(r, 'address'),
      url: str(r, 'url'),
      registeredAt: num(r, 'registeredAt'),
      active: r.active === true,
    }));
  }

  /** Per-asset reserves and balances; pass the last asset as after for the next page. */
  async reserves(after = '', limit = 100): Promise<AssetReserve[]> {
    return ((await this.json<Raw[]>(`ReservesJSON(${q(after)}, ${limit})`)) ?? []).map((r) => ({
      asset: str(r, 'asset'),
      reserve: big(r, 'reserve'),
      balance: big(r, 'balance'),
      solvent: r.solvent === true,
    }));
  }

  async hasClaimed(id: string, addr: string): Promise<boolean> {
    return (await this.rpc.qeval(this.realm, `HasClaimed(${BigInt(id)}, ${q(addr)})`)) === 'true';
  }

  /** Name, symbol, decimals, plus owner's balance and allowance to Coo. null for unknown assets. */
  async tokenInfo(asset: string, owner = ''): Promise<TokenInfo | null> {
    const r = await this.json<Raw>(`TokenInfoJSON(${q(asset)}, ${q(owner)})`);
    if (!r) return null;
    return {
      asset: str(r, 'asset'),
      name: cleanLine(str(r, 'name')),
      symbol: cleanLine(str(r, 'symbol')),
      decimals: num(r, 'decimals'),
      native: r.native === true,
      balance: big(r, 'balance'),
      allowance: big(r, 'allowance'),
    };
  }

  async campaign(id: string): Promise<Campaign | null> {
    const r = await this.json<Raw>(`CampaignJSON(${BigInt(id)})`);
    return r ? toCampaign(r) : null;
  }

  /** addr's campaigns newest first; pass the last id as beforeId for the next page. */
  async campaignsByCreator(addr: string, limit = 100, beforeId = '0'): Promise<Campaign[]> {
    const expr = `CampaignsByCreatorJSON(${q(addr)}, ${BigInt(beforeId)}, ${limit})`;
    return ((await this.json<Raw[]>(expr)) ?? []).map(toCampaign);
  }

  /**
   * Every creator's campaigns newest first. Ids are sequential and campaigns
   * are never deleted (ConfigJSON's count is the last id), so a page is the
   * `limit` ids below beforeId (0: from the newest).
   */
  async recentCampaigns(limit = 12, beforeId = '0'): Promise<Campaign[]> {
    const top = beforeId === '0' ? (await this.config()).campaigns : Number(beforeId) - 1;
    const ids: number[] = [];
    for (let id = top; id >= 1 && ids.length < limit; id--) ids.push(id);
    const found = await Promise.all(ids.map((id) => this.campaign(String(id))));
    return found.filter((c): c is Campaign => c !== null);
  }

  /** Page `page` (from 1) of every campaign, newest first, with the total count for the pager. */
  async campaignPage(page: number, perPage: number): Promise<{ campaigns: Campaign[]; total: number }> {
    const total = (await this.config()).campaigns;
    const top = total - (page - 1) * perPage;
    if (top < 1) return { campaigns: [], total };
    return { campaigns: await this.recentCampaigns(perPage, String(top + 1)), total };
  }

  async link(id: string, pubKey: string): Promise<LinkState | null> {
    const r = await this.json<Raw>(`LinkJSON(${BigInt(id)}, ${q(pubKey)})`);
    return r ? toLink(r) : null;
  }

  /** A link's message card while it is stored (until the campaign's storage is purged), else "". */
  async linkCard(id: string, pubKey: string): Promise<string> {
    return this.rpc.qeval(this.realm, `LinkCard(${BigInt(id)}, ${q(pubKey)})`);
  }

  async links(id: string, after = '', limit = 100): Promise<LinkState[]> {
    return ((await this.json<Raw[]>(`LinksJSON(${BigInt(id)}, ${q(after)}, ${limit})`)) ?? []).map(toLink);
  }

  /** Every registered link of a campaign (pages of 100, ordered by pubKey). */
  async allLinks(id: string): Promise<LinkState[]> {
    const out: LinkState[] = [];
    let after = '';
    for (;;) {
      const page = await this.links(id, after, 100);
      out.push(...page);
      if (page.length < 100) return out;
      after = page[page.length - 1]!.pubKey;
    }
  }
}

export interface CreateParams {
  title: string;
  asset: string;
  mode: CampaignMode;
  /** Total gifts in asset units (fixed/shared: maxClaims × amount per claim). */
  pot: bigint;
  maxClaims: number;
  claimEnd: number;
  /** Shared mode: the keeper that gates claims. */
  gatekeeper?: string;
  options?: string;
  /** ugnot service fee (see serviceFee). */
  serviceFee?: bigint;
  /**
   * The message card size (ConfigJSON cardLen) the creator was shown and
   * whose storage deposit was quoted: CreateCampaign refuses the campaign if
   * the realm's card size changed since (invalid_argument).
   */
  cardLen: number;
  /**
   * The claim fee (ConfigJSON claimFee, ugnot per gift) the creator was
   * shown and deposits for every gift: CreateCampaign refuses the campaign
   * if the realm's claim fee changed since (invalid_argument).
   */
  claimFee: bigint;
}

/** What a deposit costs: ugnot attached to the call, token units pulled with TransferFrom. */
export interface Deposit {
  ugnot: bigint;
  token: bigint;
}

/** The ugnot service fee for maxClaims gifts (with the campaign fee when creating). Goes to the Coo treasury. */
export function serviceFee(cfg: Pick<RealmConfig, 'campaignFee' | 'linkFee'>, maxClaims: number, creating = true): bigint {
  return BigInt(maxClaims) * cfg.linkFee + (creating ? cfg.campaignFee : 0n);
}

/**
 * The claim fees deposited for gifts gifts: one claimFee (ugnot) each. The
 * campaign holds them; each claim a keeper submits pays it one, and Close
 * refunds the rest to the creator.
 */
export function claimFees(claimFee: bigint, gifts: number): bigint {
  return BigInt(Math.max(0, gifts)) * claimFee;
}

/** CreateCampaign's deposit: the pot, the service fee and the claim fee of every gift. */
export function createDeposit(p: Pick<CreateParams, 'asset' | 'pot' | 'serviceFee' | 'maxClaims' | 'claimFee'>): Deposit {
  const fees = (p.serviceFee ?? 0n) + claimFees(p.claimFee, p.maxClaims);
  return p.asset === DENOM ? { ugnot: p.pot + fees, token: 0n } : { ugnot: fees, token: p.pot };
}

/** What creating a campaign costs, as the create form shows it. */
export interface CreateCost {
  /** The gifts (asset units: ugnot for GNOT, token units for a GRC20). */
  gifts: bigint;
  /** ugnot to the Coo treasury: the campaign fee and the link fee of every gift. Not refunded. */
  serviceFee: bigint;
  /** ugnot held for the claim fee of every gift: paid per relayed claim, the unused ones refunded on Close. */
  claimFees: bigint;
  /** ugnot per gift: its claim fee plus its link fee. */
  feePerLink: bigint;
  /** Estimated ugnot of registering the links (storagePerLink each), paid by the registration transactions. */
  linkRegistration: bigint;
  /** What CreateCampaign takes: ugnot attached (GNOT gifts included) and token units pulled. */
  total: Deposit;
  /** total plus linkRegistration: what the whole setup costs, an estimate. */
  estimate: Deposit;
}

/**
 * The cost of creating a campaign of maxClaims gifts and pot (CreateCampaign's
 * deposit, split for display) whose links (links of them, cardLen characters
 * of card each) are registered afterwards.
 */
export function createCost(
  cfg: Pick<RealmConfig, 'campaignFee' | 'linkFee' | 'claimFee' | 'cardLen'>,
  p: Pick<CreateParams, 'asset' | 'pot' | 'maxClaims'> & { links: number },
): CreateCost {
  const service = serviceFee(cfg, p.maxClaims);
  const total = createDeposit({ asset: p.asset, pot: p.pot, serviceFee: service, maxClaims: p.maxClaims, claimFee: cfg.claimFee });
  const linkRegistration = BigInt(Math.max(0, p.links)) * storagePerLink(cfg.cardLen);
  return {
    gifts: p.pot,
    serviceFee: service,
    claimFees: claimFees(cfg.claimFee, p.maxClaims),
    feePerLink: cfg.claimFee + cfg.linkFee,
    linkRegistration,
    total,
    estimate: { ugnot: total.ugnot + linkRegistration, token: total.token },
  };
}

/** TopUp's deposit: addPot, fees (serviceFee(cfg, addClaims, false)) and the campaign's claim fee of every added gift. */
export function topUpDeposit(c: Pick<Campaign, 'asset' | 'claimFee'>, addClaims: number, addPot: bigint, fees: bigint): Deposit {
  const ugnot = fees + claimFees(c.claimFee, addClaims);
  return c.asset === DENOM ? { ugnot: addPot + ugnot, token: 0n } : { ugnot, token: addPot };
}

/**
 * Rough storage deposit per link, paid by the creator when registering it
 * (gnodev: 100 ugnot/byte; a link is its message card plus ~430 bytes of
 * key, claim record and tree overhead). A claim of a single-use link deletes
 * its card (cardRefund goes to the claim's signer); Purge deletes the rest
 * and refunds the creator.
 */
export function storagePerLink(cardLen: number, ugnotPerByte = 100n): bigint {
  return BigInt(cardLen + 430) * ugnotPerByte;
}

/**
 * Rough storage refund of deleting one message card, paid to whoever signs
 * the claim of a single-use link (gnodev measured ~37,500 ugnot for a
 * 400-char card).
 */
export function cardRefund(cardLen: number, ugnotPerByte = 100n): bigint {
  return BigInt(cardLen) * ugnotPerByte;
}

/**
 * The realm's own address, the spender of a GRC20 Approve: derived here from
 * the realm path this site is built for, not taken from the RPC node. A node
 * reporting another address (ConfigJSON) is refused: an approval to it
 * would let that address pull the creator's tokens.
 */
export function realmSpender(realm: string, reported: string): string {
  const own = packageAddress(realm);
  if (reported !== own) throw new Error(t('error.realmAddress', { realm, want: own, got: reported || '?' }));
  return own;
}

const sendOf = (ugnot: bigint) => (ugnot > 0n ? { send: `${ugnot}${DENOM}` } : {});

/** Tx builders for the realm's crossing functions. */
export const cooCalls = {
  /**
   * CreateCampaign; GRC20 campaigns get an Approve(coo, pot) message first
   * (same transaction) so the realm can pull the pot with TransferFrom.
   */
  createCampaign(realm: string, cooAddress: string, p: CreateParams): ContractCall[] {
    const d = createDeposit(p);
    const create: ContractCall = {
      pkgPath: realm,
      func: 'CreateCampaign',
      args: [
        p.title,
        p.asset,
        p.mode,
        p.pot.toString(),
        String(p.maxClaims),
        String(p.claimEnd),
        p.gatekeeper ?? '',
        p.options ?? '',
        String(p.cardLen),
        p.claimFee.toString(),
      ],
      ...sendOf(d.ugnot),
    };
    return d.token > 0n ? [cooCalls.approve(p.asset, cooAddress, d.token), create] : [create];
  },
  approve(asset: string, spender: string, amount: bigint): ContractCall {
    return { pkgPath: tokenRealm(asset), func: 'Approve', args: [spender, amount.toString()] };
  },
  /** entries: "pubKey[:seal][:card]" (seal in sealed mode, card when cardLen > 0). */
  addLinks(realm: string, id: string, entries: string[]): ContractCall {
    return { pkgPath: realm, func: 'AddLinks', args: [id, entries.join(',')] };
  },
  revokeLink(realm: string, id: string, pubKey: string): ContractCall {
    return { pkgPath: realm, func: 'RevokeLink', args: [id, pubKey] };
  },
  /** fees: serviceFee(cfg, addClaims, false); the campaign's claim fees for addClaims are added. */
  topUp(realm: string, cooAddress: string, c: Pick<Campaign, 'id' | 'asset' | 'claimFee'>, addClaims: number, addPot: bigint, fees = 0n): ContractCall[] {
    const d = topUpDeposit(c, addClaims, addPot, fees);
    const call: ContractCall = { pkgPath: realm, func: 'TopUp', args: [c.id, String(addClaims), addPot.toString()], ...sendOf(d.ugnot) };
    return d.token > 0n ? [cooCalls.approve(c.asset, cooAddress, d.token), call] : [call];
  },
  extend(realm: string, id: string, newClaimEnd: number): ContractCall {
    return { pkgPath: realm, func: 'Extend', args: [id, String(newClaimEnd)] };
  },
  setPaused(realm: string, id: string, paused: boolean): ContractCall {
    return { pkgPath: realm, func: 'SetPaused', args: [id, String(paused)] };
  },
  /** Shared campaigns: hand the QR to another keeper (creator only). */
  setGatekeeper(realm: string, id: string, gatekeeper: string): ContractCall {
    return { pkgPath: realm, func: 'SetGatekeeper', args: [id, gatekeeper] };
  },
  close(realm: string, id: string): ContractCall {
    return { pkgPath: realm, func: 'Close', args: [id] };
  },
  /** Deletes a page (up to 100 entries) of a closed campaign's storage; its deposit goes to the signer. Creator only (lib/retire.ts). */
  purge(realm: string, id: string): ContractCall {
    return { pkgPath: realm, func: 'Purge', args: [id, '0'] };
  },
  /** amount + salt open a sealed-mode link's sealed amount; omit them otherwise. */
  claim(realm: string, id: string, pubKey: string, recipient: string, keeper: string, signature: string, open?: { amount: bigint; salt: string }): ContractCall {
    return { pkgPath: realm, func: 'Claim', args: [id, pubKey, recipient, keeper, signature, (open?.amount ?? 0n).toString(), open?.salt ?? ''] };
  },
};

/*
 * Fallback gas limits, used only when a transaction cannot be simulated
 * (lib/txGas.ts: an account whose public key the chain does not know yet).
 * Measured with `.app/simulate` on a local gnodev (gnodev built from gno
 * 71169cb6e, with 852-character cards; the default is 400 now), with about
 * 1.5x headroom. Gas moves with gno versions and with the realm's state, so
 * the limits err high: the fee is paid on the limit, but running out of gas
 * costs the whole fee and does nothing.
 *
 *   CreateCampaign fixed or sealed (any size)         15.4M
 *   GRC20 Approve + CreateCampaign                    23.4M
 *   TopUp fixed 400 -> 500 / 400 -> 600 (400 links)   13.2M / 32.0M (re-shard)
 *   AddLinks 1 / 100 / 200 (852-char cards)           16.6M / 160M / 307M
 *   RevokeLink / SetPaused / Extend / SetGatekeeper   19.0M / 10.3M / 10.7M / 13.0M
 */

/**
 * Gas for AddLinks of count links with cardLen-character cards. Measured
 * 16.6M for one link and 307M for 200 before the realm checked card text;
 * the check costs about 4.5K gas per card character (100 links with
 * 852-character cards: 310-377M).
 */
export function addLinksGas(count: number, cardLen: number): number {
  return 40_000_000 + (2_500_000 + 3_000 * cardLen) * count;
}

/**
 * Links per AddLinks transaction for a campaign with cardLen-character
 * cards under a per-transaction gas cap: the largest count (at most
 * LINKS_PER_TX, at least 1) whose estimate (addLinksGas) still fits the cap
 * with the simulation margin. Long cards cost gas per character, so a
 * campaign with large cards registers fewer links per transaction.
 */
export function linksPerTx(cardLen: number, cap: number): number {
  let n = LINKS_PER_TX;
  while (n > 1 && withMargin(addLinksGas(n, cardLen)) > cap) n--;
  return n;
}

/** A small creator call (RevokeLink, SetPaused, Extend, SetGatekeeper: 10-19M measured). */
export const CALL_GAS = 30_000_000;

/** A GRC20 Approve in front of a deposit (8M measured). */
const APPROVE_GAS = 15_000_000;

/**
 * Extra gas of a shared CreateCampaign: above 128 gifts it creates the
 * campaign's 32 claimant sets. It stores nothing per gift, so its cost does
 * not grow with maxClaims.
 */
const SHARED_CREATE_GAS = 15_000_000;

/** Gas per registered link (and shared claimant) moved when a campaign is re-sharded (about 47K measured). */
const RESHARD_GAS_PER_ENTRY = 75_000;

/**
 * Gift counts above which the realm spreads a campaign's links over more
 * buckets (realm shallowShardsAbove and deepShardsAbove): 16 buckets above
 * 128 gifts, 256 above 2048. Crossing one moves every registered link.
 */
export const SHARD_THRESHOLDS = [128, 2048] as const;

/** Whether growing a campaign from maxClaims by addClaims gifts crosses a shard threshold. */
export function crossesShardThreshold(maxClaims: number, addClaims: number): boolean {
  return SHARD_THRESHOLDS.some((t) => maxClaims <= t && maxClaims + addClaims > t);
}

/** Gas for CreateCampaign (with its Approve for a GRC20 gift): the same for any number of gifts. */
export function createGas(p: Pick<CreateParams, 'asset' | 'mode'>): number {
  const approve = p.asset === DENOM ? 0 : APPROVE_GAS;
  return 25_000_000 + approve + (p.mode === 'shared' ? SHARED_CREATE_GAS : 0);
}

/**
 * Gas for TopUp (with its Approve for a GRC20 gift), with re-sharding every
 * registered link (and shared claimant) when the campaign crosses a shard
 * threshold.
 */
export function topUpGas(c: Pick<Campaign, 'asset' | 'maxClaims' | 'linkCount' | 'claimed'>, addClaims: number): number {
  const approve = c.asset === DENOM ? 0 : APPROVE_GAS;
  const reshard = crossesShardThreshold(c.maxClaims, addClaims) ? 10_000_000 + (c.linkCount + c.claimed) * RESHARD_GAS_PER_ENTRY : 0;
  return 20_000_000 + approve + reshard;
}

/** Gas for Close: a fixed amount of work whatever the campaign's size (14.2M measured, gno 4c8ca191a). */
export const CLOSE_GAS = 25_000_000;

/**
 * Gas for one full Purge page (100 storage entries: 101-140M measured) when
 * it cannot be simulated. The web sizes Close and Purge by simulation (retire.ts).
 */
export const PURGE_GAS = 160_000_000;

/** Must stay byte-identical to coo.ClaimMessage. */
export function claimMessage(chainId: string, realm: string, campaignId: string, recipient: string, keeper: string): string {
  return [CLAIM_MESSAGE_VERSION, chainId, realm, BigInt(campaignId).toString(), recipient, keeper].join('|');
}

export interface LinkKey {
  seed: string; // base64url, 43 chars: the URL secret
  pubKey: string; // 64 lowercase hex chars
}

/** A fresh random link key (legacy links; new links are derived, see linkKeys.ts). */
export function generateLinkKey(): LinkKey {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  return { seed: base64urlnopad.encode(seed), pubKey: toHex(ed25519.getPublicKey(seed)) };
}

export function seedToPubKey(seed: string | Uint8Array): string {
  return toHex(ed25519.getPublicKey(typeof seed === 'string' ? decodeSeed(seed) : seed));
}

export function decodeSeed(seed: string): Uint8Array {
  const b = base64urlnopad.decode(seed);
  if (b.length !== 32) throw new Error('link key must be 32 bytes');
  return b;
}

/** Signs the claim message with the link key; returns 128 hex chars. */
export function signClaim(seed: string | Uint8Array, message: string): string {
  return toHex(ed25519.sign(utf8Encode(message), typeof seed === 'string' ? decodeSeed(seed) : seed));
}

export function verifyClaim(pubKey: string, message: string, signature: string): boolean {
  try {
    return ed25519.verify(fromHex(signature), utf8Encode(message), fromHex(pubKey));
  } catch {
    return false;
  }
}

export function linkUrl(origin: string, campaignId: string, seed: string): string {
  return `${origin.replace(/\/+$/, '')}/c/${campaignId}#k=${seed}`;
}

/** Extracts and validates the secret from a `#k=…` fragment (ignoring a `?…` appended after it). */
export function parseLinkFragment(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, '').split('?')[0]);
  const k = params.get('k');
  if (!k) return null;
  try {
    decodeSeed(k);
    return k;
  } catch {
    return null;
  }
}

/**
 * The integer returned by the last call of a tx, e.g. `(123 uint64)`.
 * Multi-message txs concatenate the results of every call.
 */
export function parseTxNumber(data: string | undefined): string | null {
  const all = data ? [...data.matchAll(/\((\d+) u?int64\)/g)] : [];
  return all.length ? all[all.length - 1]![1]! : null;
}

/** "1.5" → 1500000n. Up to 6 decimals. */
export function parseGnot(input: string): bigint {
  return parseUnits(input, 6);
}

/** 1500000n → "1.5". */
export function formatGnot(ugnot: bigint): string {
  return formatUnits(ugnot, 6);
}
