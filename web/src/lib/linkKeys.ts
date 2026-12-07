/**
 * Deterministic link keys. The creator's wallet signs one fixed message
 * (SignArbitrary, RFC 6979 so the signature is always the same); its hash is
 * a master key from which every link secret and PIN is derived:
 *
 *   master   = sha256(signature)
 *   secret_i = HMAC-SHA256(master, "coo:link:v1|<campaignId>|<i>")   → URL #k=
 *   pin_i    = HMAC-SHA256(master, "coo:pin:v1|<campaignId>|<i>")    → 6 digits
 *
 * The ed25519 seed registered on chain is the secret itself, or for PIN
 * campaigns scrypt(PIN, "coo:pin:v1|" ‖ secret). Lost browser storage is
 * recovered by signing again and matching the derived public keys.
 *
 * Campaigns created with a key nonce sign a message of their own
 * (campaignMasterMessage), so one phished signature exposes one campaign:
 *
 *   v3 (option k3=<nonce>, new campaigns): master = sha256("coo:master:v3|" ‖ r ‖ s),
 *      with s of the signature taken in its low form (s ≤ n/2), so a wallet
 *      that returns the other valid form of the same signature derives the
 *      same links.
 *   v2 (option k2=<nonce>): master = sha256(signature bytes), as returned.
 *   v1 (no nonce, older campaigns): the account-wide message, same master.
 *
 * Each campaign keeps deriving with the version it was created with, so
 * existing links are always recovered the same way.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { hmac } from '@noble/hashes/hmac.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { base64urlnopad } from '@scure/base';

import { concatBytes, fromBase64, toHex, utf8Encode } from './bytes';
import { decodeSeed, seedToPubKey } from './coo';

export const PIN_DIGITS = 6;
/** scrypt cost: ~32 MiB, a few hundred ms on a phone. */
export const PIN_SCRYPT = { N: 2 ** 15, r: 8, p: 1, dkLen: 32 } as const;

/**
 * The message whose signature is the master key. Whoever holds that
 * signature can derive every link of the account, so the message names the
 * site it belongs to and tells the user not to sign it anywhere else.
 * A different origin derives different links.
 */
export function masterMessage(chainId: string, realm: string, account: string, origin: string): string {
  return [
    'Coo link keys v1',
    `site: ${origin}`,
    `chain: ${chainId}`,
    `realm: ${realm}`,
    `account: ${account}`,
    '',
    `Sign only on ${origin}. This signature unlocks every gift link of this account: never sign this message for another site.`,
    'It is not a transaction and costs nothing.',
  ].join('\n');
}

/** Link-key versions: v1 account-wide, v2 and v3 per campaign (see the top of this file). */
export type KeyVersion = 1 | 2 | 3;

/** How a campaign's links are derived: its version, and the key nonce of a v2 or v3 campaign. */
export type KeyScheme = { version: 1 } | { version: 2 | 3; nonce: string };

/** Campaign options holding the key nonce: k3=<32 hex> (v3), k2=<32 hex> (v2). */
const NONCE_OPTIONS = { 2: 'k2=', 3: 'k3=' } as const;
const NONCE_RE = /^[0-9a-f]{32}$/;

function nonceIn(options: string, prefix: string): string | null {
  for (const o of options.split(',')) {
    if (o.startsWith(prefix) && NONCE_RE.test(o.slice(prefix.length))) return o.slice(prefix.length);
  }
  return null;
}

/** The link-key scheme a campaign's options name: v3 if they hold a k3 nonce, else v2 with a k2 nonce, else v1. */
export function keyScheme(options: string): KeyScheme {
  const v3 = nonceIn(options, NONCE_OPTIONS[3]);
  if (v3) return { version: 3, nonce: v3 };
  const v2 = nonceIn(options, NONCE_OPTIONS[2]);
  return v2 ? { version: 2, nonce: v2 } : { version: 1 };
}

/** A fresh key nonce (128 random bits), recorded in the campaign options at creation. */
export function newKeyNonce(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(16)));
}

/** The campaign option that records a key nonce: v3 for new campaigns. */
export function keyNonceOption(nonce: string, version: 2 | 3 = 3): string {
  if (!NONCE_RE.test(nonce)) throw new Error('bad key nonce');
  return NONCE_OPTIONS[version] + nonce;
}

/** The key nonce of a campaign (v2 or v3), or null for a campaign made before nonces (v1 keys). */
export function keyNonce(options: string): string | null {
  const s = keyScheme(options);
  return s.version === 1 ? null : s.nonce;
}

/**
 * The v2 or v3 master message: one campaign's links. A signature phished
 * with it exposes that campaign only, and the random nonce (unknown until
 * the campaign exists) keeps a phisher from collecting signatures for
 * campaigns not created yet. The two versions differ only in their first
 * line, so one version's signature never serves the other.
 */
export function campaignMasterMessage(chainId: string, realm: string, account: string, origin: string, campaignId: string, nonce: string, version: 2 | 3 = 2): string {
  return [
    `Coo link keys v${version}`,
    `site: ${origin}`,
    `chain: ${chainId}`,
    `realm: ${realm}`,
    `account: ${account}`,
    `campaign: ${BigInt(campaignId)}`,
    `nonce: ${nonce}`,
    '',
    `Sign only on ${origin}. This signature unlocks the gift links of campaign #${BigInt(campaignId)}: never sign this message for another site.`,
    'It is not a transaction and costs nothing.',
  ].join('\n');
}

/** v1 and v2: master = sha256(signature bytes), exactly as the wallet returned them. */
export function masterFromSignature(signatureB64: string): Uint8Array {
  return sha256(fromBase64(signatureB64));
}

/**
 * v3: master = sha256("coo:master:v3|" ‖ r ‖ s) over the 64-byte compact
 * signature with s in its low form. An ECDSA signature (r, s) is equally
 * valid as (r, n − s); taking the low one makes the master the same for
 * either form, whatever a wallet version returns. Throws on bytes that are
 * not a compact secp256k1 signature.
 */
export function canonicalMasterFromSignature(signatureB64: string): Uint8Array {
  const sig = secp256k1.Signature.fromBytes(fromBase64(signatureB64), 'compact');
  const low = sig.hasHighS() ? new secp256k1.Signature(sig.r, secp256k1.Point.CURVE().n - sig.s) : sig;
  return sha256(concatBytes(utf8Encode('coo:master:v3|'), low.toBytes('compact')));
}

/** The master key of a link-key version from the wallet's signature of its message. */
export function masterForVersion(version: KeyVersion, signatureB64: string): Uint8Array {
  return version === 3 ? canonicalMasterFromSignature(signatureB64) : masterFromSignature(signatureB64);
}

export function linkSecret(master: Uint8Array, campaignId: string, index: number): string {
  return base64urlnopad.encode(hmac(sha256, master, utf8Encode(`coo:link:v1|${BigInt(campaignId)}|${index}`)));
}

export function linkPin(master: Uint8Array, campaignId: string, index: number): string {
  const h = hmac(sha256, master, utf8Encode(`coo:pin:v1|${BigInt(campaignId)}|${index}`));
  const n = new DataView(h.buffer, h.byteOffset, 8).getBigUint64(0) % 10n ** BigInt(PIN_DIGITS);
  return n.toString().padStart(PIN_DIGITS, '0');
}

/** The ed25519 seed of a link: the URL secret, or scrypt(PIN, secret) when a PIN is used. */
export async function signingSeed(secret: string, pin?: string, onProgress?: (p: number) => void): Promise<Uint8Array> {
  const raw = decodeSeed(secret);
  if (pin === undefined) return raw;
  return scryptAsync(utf8Encode(pin), concatBytes(utf8Encode('coo:pin:v1|'), raw), {
    ...PIN_SCRYPT,
    ...(onProgress ? { onProgress } : {}),
  });
}

export interface DerivedLink {
  index: number;
  seed: string; // URL secret
  pubKey: string;
  pin?: string;
}

/** Derives link `index` of a campaign. */
export async function deriveLink(master: Uint8Array, campaignId: string, index: number, withPin: boolean): Promise<DerivedLink> {
  const seed = linkSecret(master, campaignId, index);
  if (!withPin) return { index, seed, pubKey: seedToPubKey(seed) };
  const pin = linkPin(master, campaignId, index);
  return { index, seed, pin, pubKey: seedToPubKey(await signingSeed(seed, pin)) };
}

/**
 * Whether a stored link is the one master derives at its index: its secret
 * (and so its key) and its PIN. A PIN link's key is scrypt(PIN, secret), so
 * matching secret and PIN pins it without paying for scrypt again.
 */
export function isDerivedBy(master: Uint8Array, campaignId: string, l: { index?: number; seed: string; pubKey: string; pin?: string }): boolean {
  if (l.index === undefined || linkSecret(master, campaignId, l.index) !== l.seed) return false;
  if (l.pin !== undefined) return linkPin(master, campaignId, l.index) === l.pin;
  return seedToPubKey(l.seed) === l.pubKey;
}
