/**
 * Adena mobile (iOS / Android app) over its deep link protocol v1:
 *
 *   request:  adena://request?payload=<base64url(JSON)>
 *   response: <callback>?response=<base64url(JSON)>   (the app opens the callback)
 *
 * The app answers `connect` (the account address) and `sign-and-broadcast`
 * (a transaction hash); it has no SignArbitrary, so link master keys (the
 * creator's side) still need the desktop extension.
 *
 * Anyone can put a `?response=` in front of a gift link, so an answer is
 * only taken when it names the request this browser sent last: the request
 * (its random id, what it was for, and the gift link it came from) is kept
 * until the answer comes back, then deleted. The app opens the callback in
 * a new tab, which starts with an empty sessionStorage, so the request is
 * kept in localStorage, for as long as the request is valid (30 minutes).
 * The callback names the claim page only: the link secret stays in that
 * record instead of travelling through the app and the OS URL handler.
 */
import { base64urlnopad } from '@scure/base';

import { utf8Decode, utf8Encode } from './bytes';
import { isValidAddress } from './keys';
import type { ContractCall } from './signer';
import { localStore } from './storage';

export const ADENA_ANDROID_PACKAGE = 'app.adena';
export const ADENA_PLAY_URL = `https://play.google.com/store/apps/details?id=${ADENA_ANDROID_PACKAGE}`;
/** No App Store listing is public yet; the site links to it once there is. */
export const ADENA_IOS_URL = 'https://adena.app';

/** Phones and tablets: no browser extensions, Adena is the app there. */
export function isMobileDevice(): boolean {
  return typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

export function isAndroid(): boolean {
  return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
}

/** Where to get the app on this phone. */
export function adenaAppStoreUrl(): string {
  return isAndroid() ? ADENA_PLAY_URL : ADENA_IOS_URL;
}

type Method = 'connect' | 'sign-and-broadcast';

interface RequestPayload {
  version: 1;
  id: string;
  method: Method;
  callback: string;
  dapp: { name: string; url: string; icon?: string };
  chainId: string;
  expiresAt?: number;
  params?: { messages: unknown[]; memo: string; gasWanted?: string; gasFee?: string };
}

export interface MobileResponse {
  requestId: string;
  status: 'success' | 'failure';
  data?: { address?: string; chainId?: string; hash?: string; height?: string; committed?: boolean };
  error?: { code: string; message: string };
}

/** What a request was for. */
export type MobileAction = { kind: 'connect' } | { kind: 'claim'; recipient: string };

/** A request sent to the app, kept until its answer arrives. */
export interface PendingRequest {
  id: string;
  action: MobileAction;
  /** The claim page it was sent from, and its link fragment (#k=…) to restore there. */
  campaignId: string;
  link: string;
  expiresAt: number;
}

/** Where the request is kept (see the top of this file for why not sessionStorage). */
export const PENDING_KEY = 'coo:adena-mobile:request';
/** A request older than this is not answered any more (transaction requests expire then too). */
export const REQUEST_TTL_MS = 30 * 60 * 1000;

const b64 = (s: string) => base64urlnopad.encode(utf8Encode(s));

function randomId(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return `coo.${base64urlnopad.encode(b)}`;
}

function isPending(v: unknown): v is PendingRequest {
  const p = v as PendingRequest;
  if (!p || typeof p.id !== 'string' || typeof p.campaignId !== 'string' || typeof p.link !== 'string' || typeof p.expiresAt !== 'number') return false;
  const a = p.action as MobileAction | undefined;
  return a?.kind === 'connect' || (a?.kind === 'claim' && isValidAddress(a.recipient));
}

/** The request waiting for an answer, if it is still valid. */
export function pendingRequest(now = Date.now()): PendingRequest | null {
  const raw = localStore.getItem(PENDING_KEY);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as unknown;
    if (isPending(p) && p.expiresAt > now) return p;
  } catch {
    // unreadable: dropped below
  }
  localStore.removeItem(PENDING_KEY);
  return null;
}

/**
 * Drops the kept request once it has expired or is unreadable: it holds a
 * link secret, which must not outlive the request. Run at app start, so a
 * request whose answer never came does not wait for the next claim page.
 * The address the app shared expires with it.
 */
export function dropExpiredRequest(now = Date.now()): void {
  pendingRequest(now);
  mobileAddress(now);
}

/**
 * Drops the kept request when it was sent from another link than this one:
 * a page about to load a third-party script (Turnstile) holds no other
 * link's secret.
 */
export function dropRequestUnlessFor(campaignId: string, link: string): void {
  const p = pendingRequest();
  if (p && (p.campaignId !== campaignId || p.link !== link)) localStore.removeItem(PENDING_KEY);
}

/**
 * Where the address the app shared last is kept (after the user accepted
 * it), with the time it was saved: it fills claim forms for as long as a
 * request is valid (REQUEST_TTL_MS), the time the app round trip takes, and
 * not on a later visit, where it may belong to someone else.
 */
export const ADDRESS_KEY = 'coo:adena-mobile:address';

export function saveMobileAddress(address: string, now = Date.now()): void {
  // Storage blocked: the address only fills this page.
  localStore.setItem(ADDRESS_KEY, JSON.stringify({ address, savedAt: now }));
}

/** The address the app shared, while it is fresh; an older, unreadable or plain (undated) one is dropped. */
export function mobileAddress(now = Date.now()): string {
  const raw = localStore.getItem(ADDRESS_KEY);
  if (!raw) return '';
  try {
    const v = JSON.parse(raw) as { address?: unknown; savedAt?: unknown } | null;
    if (v && typeof v.address === 'string' && isValidAddress(v.address) && typeof v.savedAt === 'number' && v.savedAt <= now && now - v.savedAt < REQUEST_TTL_MS) return v.address;
  } catch {
    // unreadable: dropped below
  }
  localStore.removeItem(ADDRESS_KEY);
  return '';
}

/** Forgets the kept request if it was sent from this link (its gift was just claimed). */
export function forgetRequestFor(campaignId: string, link: string): void {
  const p = pendingRequest();
  if (p && p.campaignId === campaignId && p.link === link) localStore.removeItem(PENDING_KEY);
}

/** Keeps a new request (it replaces any earlier one) and returns its id. */
function remember(action: MobileAction, from: { campaignId: string; link: string }): string {
  const id = randomId();
  const p: PendingRequest = { id, action, campaignId: from.campaignId, link: from.link, expiresAt: Date.now() + REQUEST_TTL_MS };
  localStore.setItem(PENDING_KEY, JSON.stringify(p));
  return id;
}

/**
 * The URL that opens Adena with the request. Android gets an intent: URL, so
 * a phone without the app lands on the Play Store instead of an error.
 */
export function requestUrl(payload: RequestPayload): string {
  const query = `payload=${encodeURIComponent(b64(JSON.stringify(payload)))}`;
  if (isAndroid()) {
    return `intent://request?${query}#Intent;scheme=adena;package=${ADENA_ANDROID_PACKAGE};S.browser_fallback_url=${encodeURIComponent(ADENA_PLAY_URL)};end`;
  }
  return `adena://request?${query}`;
}

/** Where a request comes from: the claim page (callback, without the link secret) and its link. */
export interface RequestOrigin {
  callback: string;
  campaignId: string;
  /** The link fragment (#k=…), kept here and restored when the answer opens the page. */
  link: string;
}

function base(action: MobileAction, method: Method, chainId: string, from: RequestOrigin): RequestPayload {
  return {
    version: 1,
    id: remember(action, from),
    method,
    callback: from.callback,
    dapp: { name: 'Coo', url: location.origin, icon: `${location.origin}/coo.svg` },
    chainId,
  };
}

/** Asks the app for its account address. */
export function connectRequest(chainId: string, from: RequestOrigin): string {
  return requestUrl(base({ kind: 'connect' }, 'connect', chainId, from));
}

/** Asks the app to sign and broadcast a claim (realm calls from caller, who is also the recipient). */
export function broadcastRequest(opts: {
  chainId: string;
  from: RequestOrigin;
  caller: string;
  calls: ContractCall[];
  gasWanted: number;
  /** Fee in ugnot at the chain's gas price (fee.ts), for the same gasWanted. */
  gasFee: bigint;
}): string {
  return requestUrl({
    ...base({ kind: 'claim', recipient: opts.caller }, 'sign-and-broadcast', opts.chainId, opts.from),
    // Transaction requests must expire within a day; a gift link answer is wanted now.
    expiresAt: Date.now() + REQUEST_TTL_MS,
    params: {
      messages: opts.calls.map((c) => ({
        type: '/vm.m_call',
        value: { caller: opts.caller, send: c.send ?? '', pkg_path: c.pkgPath, func: c.func, args: c.args },
      })),
      memo: '',
      gasWanted: String(opts.gasWanted),
      gasFee: `${opts.gasFee}ugnot`,
    },
  });
}

/** An answer to the request this browser sent, with that request. */
export interface MobileAnswer {
  response: MobileResponse;
  request: PendingRequest;
}

/**
 * Splits `?response=…` out of a URL's query and fragment: the app appends
 * it to the callback as given, so an older callback that carried the link
 * fragment comes back as `#k=…?response=…`.
 */
export function splitResponse(search: string, hash: string): { raw: string | null; search: string; hash: string } {
  const params = new URLSearchParams(search);
  let raw = params.get('response');
  params.delete('response');
  const q = params.toString();
  let h = hash;
  const inHash = /[?&]response=([^&#?]*)/.exec(h);
  if (inHash) {
    raw ??= inHash[1]!; // base64url: nothing to unescape
    h = (h.slice(0, inHash.index) + h.slice(inHash.index + inHash[0].length)).replace(/[?&]$/, '');
  }
  return { raw, search: q ? `?${q}` : '', hash: h };
}

function decodeResponse(raw: string): MobileResponse | null {
  try {
    const r = JSON.parse(utf8Decode(base64urlnopad.decode(raw.replace(/=+$/, '')))) as MobileResponse;
    return r && typeof r.requestId === 'string' && (r.status === 'success' || r.status === 'failure') ? r : null;
  } catch {
    return null;
  }
}

/**
 * Takes the app's answer out of the address bar (?response=…), once: the
 * history keeps no copy. Only an answer to the pending request counts; that
 * request is then used up. Null when there is none, it does not parse, or
 * it answers something this browser did not ask (the pending request then
 * stays for its real answer).
 */
export function takeMobileResponse(): MobileAnswer | null {
  const { raw, search, hash } = splitResponse(location.search, location.hash);
  if (raw === null) return null;
  history.replaceState(history.state, '', location.pathname + search + hash);
  const response = decodeResponse(raw);
  const request = pendingRequest();
  if (!response || !request || response.requestId !== request.id) return null;
  localStore.removeItem(PENDING_KEY);
  return { response, request };
}

/** The address a connect answer shares, if it is one. */
export function answeredAddress(a: MobileAnswer): string | null {
  const addr = a.request.action.kind === 'connect' && a.response.status === 'success' ? a.response.data?.address : undefined;
  return addr && isValidAddress(addr) ? addr : null;
}

/**
 * What a failure answer says, never its free text (the app's message is
 * shown nowhere): whether the user declined, and the error code when it is
 * a plain one (A-Z, 0-9, _), for support.
 */
export function failureOf(r: MobileResponse): { rejected: boolean; code: string | null } {
  const code = typeof r.error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(r.error.code) ? r.error.code : null;
  return { rejected: code === 'USER_REJECTED' || code?.endsWith('_REJECTED') === true, code };
}

/**
 * Opens the app. If the page is still in front a moment later, the app did
 * not open (not installed, or the browser refused): onMissing runs then.
 */
export function openAdenaApp(url: string, onMissing: () => void): void {
  let left = false;
  const away = () => {
    if (document.hidden) left = true;
  };
  document.addEventListener('visibilitychange', away);
  window.addEventListener('pagehide', away);
  location.href = url;
  setTimeout(() => {
    document.removeEventListener('visibilitychange', away);
    window.removeEventListener('pagehide', away);
    if (!left && !document.hidden) onMissing();
  }, 2000);
}
