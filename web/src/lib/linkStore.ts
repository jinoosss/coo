/**
 * Link secrets are cached in the creator's browser (localStorage). New links
 * are derived from a wallet signature (linkKeys.ts), so a lost cache can be
 * rebuilt with "Recover links"; legacy random links can only be refunded.
 */
import { t } from '../i18n/core';
import type { LinkKey } from './coo';
import { localStore } from './storage';

export interface StoredLink extends LinkKey {
  /** Derivation index (deterministic links); absent for legacy random keys. */
  index?: number;
  /** PIN campaigns: the PIN to hand out separately from the link. */
  pin?: string;
  /** Sealed campaigns: this link's gift (asset units, decimal string). */
  amount?: string;
  /** Derived links: the account whose signature derived them (absent on links stored before it was recorded). */
  account?: string;
  /** True once AddLinks with this key succeeded. */
  registered: boolean;
  createdAt: number;
}

const storeKey = (chainId: string, realm: string, id: string) => `coo:links:v1:${chainId}:${realm}:${id}`;
const messageKey = (chainId: string, realm: string, id: string) => `coo:message:v1:${chainId}:${realm}:${id}`;
const tiersKey = (chainId: string, realm: string, id: string) => `coo:tiers:v1:${chainId}:${realm}:${id}`;
const giftsTargetKey = (chainId: string, realm: string, id: string) => `coo:gifts-target:v1:${chainId}:${realm}:${id}`;

export class LinkStore {
  constructor(
    private readonly chainId: string,
    private readonly realm: string,
    /** setItem returns false when it could not store (lib/storage.ts). */
    private readonly storage: { getItem(key: string): string | null; setItem(key: string, value: string): unknown } = localStore,
  ) {}

  load(id: string): StoredLink[] {
    try {
      const raw = this.storage.getItem(storeKey(this.chainId, this.realm, id));
      return raw ? (JSON.parse(raw) as StoredLink[]) : [];
    } catch {
      return [];
    }
  }

  /** Link secrets: a write that did not land must stop the caller (legacy links cannot be rebuilt). */
  private save(id: string, links: StoredLink[]): void {
    if (this.storage.setItem(storeKey(this.chainId, this.realm, id), JSON.stringify(links)) === false) throw new Error(t('error.storageBlocked'));
  }

  /** Appends freshly generated keys as unregistered. */
  addPending(id: string, keys: (LinkKey & Partial<Pick<StoredLink, 'index' | 'pin' | 'amount' | 'account'>>)[]): StoredLink[] {
    const now = Date.now();
    const next = [...this.load(id), ...keys.map((k) => ({ ...k, registered: false, createdAt: now }))];
    this.save(id, next);
    return next;
  }

  /** Adds or replaces links by pubKey (recovery), keeping derivation order. */
  upsert(id: string, links: StoredLink[]): StoredLink[] {
    const by = new Map(this.load(id).map((l) => [l.pubKey, l]));
    for (const l of links) by.set(l.pubKey, { ...by.get(l.pubKey), ...l });
    const next = [...by.values()].sort((a, b) => (a.index ?? -1) - (b.index ?? -1) || a.createdAt - b.createdAt);
    this.save(id, next);
    return next;
  }

  /** Next unused derivation index. */
  nextIndex(id: string): number {
    return this.load(id).reduce((m, l) => (l.index !== undefined && l.index >= m ? l.index + 1 : m), 0);
  }

  markRegistered(id: string, pubKeys: string[]): StoredLink[] {
    const set = new Set(pubKeys);
    const next = this.load(id).map((l) => (set.has(l.pubKey) ? { ...l, registered: true } : l));
    this.save(id, next);
    return next;
  }

  /** Marks every stored key that the chain already knows as registered. */
  syncRegistered(id: string, onChain: Set<string>): StoredLink[] {
    const cur = this.load(id);
    if (!cur.some((l) => !l.registered && onChain.has(l.pubKey))) return cur;
    return this.markRegistered(id, cur.filter((l) => onChain.has(l.pubKey)).map((l) => l.pubKey));
  }

  /** The campaign message written into new links' cards ("" if unknown here). */
  loadMessage(id: string): string {
    try {
      return this.storage.getItem(messageKey(this.chainId, this.realm, id)) ?? '';
    } catch {
      return '';
    }
  }

  saveMessage(id: string, message: string): void {
    this.storage.setItem(messageKey(this.chainId, this.realm, id), message);
  }

  /** Gifts by amount: the amounts still to make links for (see lib/tiers). */
  loadTiers(id: string): { amount: string; count: number }[] {
    try {
      const v = JSON.parse(this.storage.getItem(tiersKey(this.chainId, this.realm, id)) ?? '[]') as unknown;
      return Array.isArray(v) ? v.filter((r): r is { amount: string; count: number } => typeof r?.amount === 'string' && /^\d+$/.test(r.amount) && Number.isInteger(r?.count) && r.count > 0) : [];
    } catch {
      return [];
    }
  }

  saveTiers(id: string, tiers: { amount: string; count: number }[]): void {
    this.storage.setItem(tiersKey(this.chainId, this.realm, id), JSON.stringify(tiers));
  }

  /**
   * Shared campaigns built in several transactions (lib/sharedSplit.ts): the
   * number of gifts the creator asked for, kept until the campaign holds
   * them, so a run that stopped midway can be continued. null when none.
   */
  loadGiftsTarget(id: string): number | null {
    const v = Number(this.storage.getItem(giftsTargetKey(this.chainId, this.realm, id)) ?? '');
    return Number.isSafeInteger(v) && v > 0 ? v : null;
  }

  saveGiftsTarget(id: string, target: number | null): void {
    this.storage.setItem(giftsTargetKey(this.chainId, this.realm, id), target === null ? '' : String(target));
  }

  /** Drops these unregistered keys (registered ones are kept). */
  dropUnregistered(id: string, pubKeys: string[]): StoredLink[] {
    const set = new Set(pubKeys);
    const next = this.load(id).filter((l) => l.registered || !set.has(l.pubKey));
    this.save(id, next);
    return next;
  }
}

export function toCsv(rows: string[][]): string {
  return rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n') + '\n';
}

export function download(filename: string, text: string, type = 'text/csv'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
