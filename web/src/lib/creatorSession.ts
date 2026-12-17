/**
 * Creator sessions: the creator pages ("your campaigns", a campaign's manage
 * page) open once the wallet proves it holds the account, and stay open for
 * a day on this browser.
 *
 * This is an entrance, not access control: campaigns are public on chain,
 * and every change a creator makes is still a transaction the wallet signs.
 * It keeps a stale wallet connection or a switched Adena account from
 * landing on another account's controls, and separates visitors from
 * creators.
 *
 * The proof is a SignArbitrary signature over creatorSessionMessage in the
 * gno sign-data format (purpose "coo/sign-in", bound to the page's origin),
 * checked when it is made. Only the outcome (account, network, expiry) is kept: the
 * signature itself is not stored. Creating a campaign from this browser also
 * opens a session, since the wallet has just signed for the account.
 *
 * The message must never read like a link-key message (linkKeys.ts): a
 * signature over one is a master key that derives gift links.
 */
import { toHex } from './bytes';
import { clearMasters } from './masterKey';
import { localStore } from './storage';

/** How long a session lasts. */
export const SESSION_MS = 24 * 3600 * 1000;

const KEY = 'coo:creator-session';

export interface CreatorSession {
  chainId: string;
  realm: string;
  address: string;
  /** ms since epoch */
  expiresAt: number;
  /** how the account was proven */
  via: 'signature' | 'create';
}

/** The text the wallet signs to open a session: one line, since Ledger signs no line break in the sign-data format. */
export function creatorSessionMessage(p: { origin: string; chainId: string; realm: string; account: string; issuedAt: number; expiresAt: number; nonce: string }): string {
  return (
    `Coo creator sign-in on ${p.origin} (chain ${p.chainId}, realm ${p.realm}, account ${p.account}, ` +
    `issued ${new Date(p.issuedAt).toISOString()}, expires ${new Date(p.expiresAt).toISOString()}, nonce ${p.nonce}). ` +
    `This opens your campaigns on ${p.origin} for 24 hours. It is not a transaction, costs nothing and does not unlock any gift link.`
  );
}

export function newSessionNonce(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(16)));
}

/** Storage the sessions live in (localStorage in the browser; swappable in tests). */
export interface SessionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function browserStorage(): SessionStorage | null {
  return typeof window === 'undefined' ? null : localStore;
}

let storage: SessionStorage | null = browserStorage();
let cached: CreatorSession | null = read();
const listeners = new Set<() => void>();

/** Tests: use another storage. */
export function useSessionStorage(s: SessionStorage | null): void {
  storage = s;
  cached = read();
  emit();
}

function read(): CreatorSession | null {
  let raw: string | null = null;
  try {
    raw = storage?.getItem(KEY) ?? null;
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Partial<CreatorSession>;
    if (typeof s.chainId !== 'string' || typeof s.realm !== 'string' || typeof s.address !== 'string' || typeof s.expiresAt !== 'number') return null;
    return { chainId: s.chainId, realm: s.realm, address: s.address, expiresAt: s.expiresAt, via: s.via === 'create' ? 'create' : 'signature' };
  } catch {
    return null;
  }
}

function emit() {
  listeners.forEach((fn) => fn());
}

export function subscribeSession(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The stored session (same object until it changes). */
export function storedSession(): CreatorSession | null {
  return cached;
}

/** Whether s opens the creator pages for this account on this network at time now. */
export function sessionValid(s: CreatorSession | null, chainId: string, realm: string, address: string | null, now = Date.now()): boolean {
  return !!s && !!address && s.chainId === chainId && s.realm === realm && s.address === address && s.expiresAt > now;
}

/** Opens a session for address (the proof has been checked by the caller). */
export function startSession(chainId: string, realm: string, address: string, via: CreatorSession['via'], now = Date.now()): CreatorSession {
  const s: CreatorSession = { chainId, realm, address, expiresAt: now + SESSION_MS, via };
  try {
    storage?.setItem(KEY, JSON.stringify(s));
  } catch {
    // storage disabled: the session lasts while the page is open
  }
  cached = s;
  emit();
  return s;
}

/**
 * The creator signs out: the session ends and the link master keys this
 * page holds in memory are forgotten, so links can be derived again only
 * after a new signature.
 */
export function signOutCreator(): void {
  clearCreatorSession();
  clearMasters();
}

/** Ends the session (sign out, wallet disconnected or switched). */
export function clearCreatorSession(): void {
  if (!cached && !read()) return;
  try {
    storage?.removeItem(KEY);
  } catch {
    // storage disabled
  }
  cached = null;
  emit();
}

// Another tab signed in or out.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== null) return;
    cached = read();
    emit();
  });
}
