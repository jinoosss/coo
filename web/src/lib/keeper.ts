/** Client of the Coo keeper (keeper/): claims, shared-link challenges, relay status, live events. */
import { parseRelayStatus, type RelayStatus } from './relay';

export interface KeeperInfo {
  chainId: string;
  realm: string;
  keeper: string;
  /** The keeper only submits claims of campaigns whose claim fee (ugnot, paid to it per claim) is at least this; "0" accepts any. */
  minClaimFee: string;
  /** Assets whose claims the keeper relays; absent means every asset. */
  assets?: string[];
  shared?: { enabled: boolean; powBits: number; captchaSiteKey?: string };
  features?: { events: boolean };
  /** Whether it relays claims now, and why not (lib/relay.ts parseRelayStatus); absent from older keepers. */
  relay?: unknown;
}

/** Whether this keeper serves the site's chain and realm: a keeper of another realm signs claims the realm refuses (bad_signature). */
export function keeperMatches(info: Pick<KeeperInfo, 'chainId' | 'realm'>, site: { chainId: string; realm: string }): boolean {
  return info.chainId === site.chainId && info.realm === site.realm;
}

/** Whether this keeper relays claims of asset (its operator may list only some tokens). */
export function keeperServesAsset(info: KeeperInfo, asset: string): boolean {
  return !info.assets || info.assets.includes(asset);
}

/** The keeper's minimum claim fee in ugnot (0 when it names none or an unreadable one). */
export function minClaimFee(info: Pick<KeeperInfo, 'minClaimFee'>): bigint {
  const raw = info.minClaimFee;
  return typeof raw === 'string' && /^\d{1,30}$/.test(raw) ? BigInt(raw) : 0n;
}

/** Whether this keeper submits claims of a campaign: its asset is relayed and its claim fee is what the keeper asks at least. */
export function keeperServes(info: KeeperInfo, campaign: { claimFee: bigint; asset: string }): boolean {
  return keeperServesAsset(info, campaign.asset) && campaign.claimFee >= minClaimFee(info);
}

export interface SubmittedClaim {
  txHash: string;
  height: string;
  asset: string;
  amount: string;
  recipient: string;
}

export interface Challenge {
  challenge: string;
  bits: number;
  expiresAt: number;
}

export interface ClaimRequest {
  campaignId: string;
  pubKey: string;
  recipient: string;
  signature: string;
  /** sealed mode: the opened sealed amount (decimal) and its salt */
  amount?: string;
  salt?: string;
  /** shared links only */
  challenge?: string;
  nonce?: string;
  captcha?: string;
}

export interface CooEvent {
  seq: number;
  height: number;
  time: number;
  txHash: string;
  type: string;
  campaignId: string;
  attrs: Record<string, string>;
}

export interface KeeperHealth {
  status: 'ok' | 'low_balance';
  keeper: string;
  balance?: string;
  minBalance: string;
  indexedHeight?: number;
}

export class KeeperError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    /** relay_paused: why the keeper is not relaying (lib/relay.ts RelayReason), when it says. */
    readonly reason = '',
  ) {
    super(message);
    this.name = 'KeeperError';
  }
}

export class KeeperClient {
  readonly url: string;
  constructor(url: string) {
    this.url = url.replace(/\/+$/, '');
  }

  private async request<T>(path: string, init?: RequestInit, okStatuses: number[] = []): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.url + path, init);
    } catch (e) {
      throw new KeeperError('unavailable', `The Coo keeper is not reachable (${(e as Error).message}).`, 0);
    }
    const body = (await res.json().catch(() => null)) as (T & { error?: { code: string; message: string; reason?: unknown }; reason?: unknown }) | null;
    if ((!res.ok && !okStatuses.includes(res.status)) || !body) {
      const err = body?.error;
      const reason = err?.reason ?? body?.reason;
      throw new KeeperError(err?.code ?? 'unavailable', err?.message ?? `keeper HTTP ${res.status}`, res.status, typeof reason === 'string' ? reason : '');
    }
    return body;
  }

  info(): Promise<KeeperInfo> {
    return this.request<KeeperInfo>('/v1/config');
  }

  /** 503 with status "low_balance" is returned as data, not thrown. */
  health(): Promise<KeeperHealth> {
    return this.request<KeeperHealth>('/healthz', undefined, [503]);
  }

  /**
   * Whether the keeper relays claims now (GET /v1/status). null when the
   * keeper does not publish it (an older keeper: ready as far as is known).
   */
  async status(): Promise<RelayStatus | null> {
    try {
      return parseRelayStatus(await this.request<unknown>('/v1/status'));
    } catch (e) {
      if (e instanceof KeeperError && e.status === 404) return null;
      throw e;
    }
  }

  challenge(campaignId: string): Promise<Challenge> {
    return this.request<Challenge>(`/v1/challenge?campaignId=${encodeURIComponent(campaignId)}`);
  }

  claim(p: ClaimRequest): Promise<SubmittedClaim> {
    return this.request<SubmittedClaim>('/v1/claims', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(p),
    });
  }

  events(campaignId: string, after = 0, limit = 100): Promise<{ events: CooEvent[]; height: number }> {
    return this.request(`/v1/campaigns/${encodeURIComponent(campaignId)}/events?after=${after}&limit=${limit}`);
  }

  /** Server-Sent Events URL; EventSource resumes with Last-Event-ID. */
  streamUrl(campaignId: string, after = 0): string {
    return `${this.url}/v1/campaigns/${encodeURIComponent(campaignId)}/stream?after=${after}`;
  }
}
