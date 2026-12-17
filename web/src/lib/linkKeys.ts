/**
 * Deterministic link keys. The creator's wallet signs one fixed message
 * (Adena SignArbitrary, RFC 6979 so the signature is always the same); its
 * hash is a master key from which every link secret and PIN is derived:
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
 *   v4 (option k4=<nonce>, new campaigns): the message is signed in the gno
 *      sign-data format (Adena 1.24+), which binds the page's origin and the
 *      purpose "coo/link-keys"; master = sha256("coo:master:v4|" ‖ r ‖ s),
 *      with s in its low form as for v3. The message is one line: Ledger
 *      signs no line break in that format.
 *   v3 (option k3=<nonce>): master = sha256("coo:master:v3|" ‖ r ‖ s),
 *      with s of the signature taken in its low form (s ≤ n/2), so a wallet
 *      that returns the other valid form of the same signature derives the
 *      same links.
 *   v2 (option k2=<nonce>): master = sha256(signature bytes), as returned.
 *
 * v1 to v3 sign the legacy SignArbitrary document, which Adena 1.24 and later
 * no longer sign: their links are recovered from browser storage or a CSV
 * backup, or with a wallet that still signs it.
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

/** Link-key versions: v1 account-wide, v2 to v4 per campaign (see the top of this file). */
export type KeyVersion = 1 | 2 | 3 | 4;

/** The versions with a key nonce of their own. */
export type CampaignKeyVersion = 2 | 3 | 4;

/** How a campaign's links are derived: its version, and the key nonce of a v2 to v4 campaign. */
export type KeyScheme = { version: 1 } | { version: CampaignKeyVersion; nonce: string };

/** Campaign options holding the key nonce: k4=<32 hex> (v4), k3=<32 hex> (v3), k2=<32 hex> (v2). */
const NONCE_OPTIONS = { 2: 'k2=', 3: 'k3=', 4: 'k4=' } as const;

/** The link-key version of new campaigns. */
export const CURRENT_KEY_VERSION = 4;

/** Whether a version signs the gno sign-data format (v4) rather than the legacy document (v1 to v3). */
export function signsSignData(version: KeyVersion): boolean {
  return version >= 4;
}
const NONCE_RE = /^[0-9a-f]{32}$/;

function nonceIn(options: string, prefix: string): string | null {
  for (const o of options.split(',')) {
    if (o.startsWith(prefix) && NONCE_RE.test(o.slice(prefix.length))) return o.slice(prefix.length);
  }
  return null;
}

/** The link-key scheme a campaign's options name: the newest of k4, k3, k2 they hold, else v1. */
export function keyScheme(options: string): KeyScheme {
  const v4 = nonceIn(options, NONCE_OPTIONS[4]);
  if (v4) return { version: 4, nonce: v4 };
  const v3 = nonceIn(options, NONCE_OPTIONS[3]);
  if (v3) return { version: 3, nonce: v3 };
  const v2 = nonceIn(options, NONCE_OPTIONS[2]);
  return v2 ? { version: 2, nonce: v2 } : { version: 1 };
}

/** A fresh key nonce (128 random bits), recorded in the campaign options at creation. */
export function newKeyNonce(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(16)));
}

/** The campaign option that records a key nonce: v4 for new campaigns. */
export function keyNonceOption(nonce: string, version: CampaignKeyVersion = CURRENT_KEY_VERSION): string {
  if (!NONCE_RE.test(nonce)) throw new Error('bad key nonce');
  return NONCE_OPTIONS[version] + nonce;
}

/** The key nonce of a campaign (v2 to v4), or null for a campaign made before nonces (v1 keys). */
export function keyNonce(options: string): string | null {
  const s = keyScheme(options);
  return s.version === 1 ? null : s.nonce;
}

/**
 * The v2 to v4 master message: one campaign's links. A signature phished
 * with it exposes that campaign only, and the random nonce (unknown until
 * the campaign exists) keeps a phisher from collecting signatures for
 * campaigns not created yet. Each version names itself first, so one
 * version's signature never serves another. v4 is one line (Ledger signs
 * no line break in the sign-data format); its document also binds the
 * page's origin, so a lookalike site gets a signature that derives nothing.
 */
export function campaignMasterMessage(chainId: string, realm: string, account: string, origin: string, campaignId: string, nonce: string, version: CampaignKeyVersion = 2): string {
  const id = BigInt(campaignId);
  if (version === 4) {
    return (
      `Coo link keys v4 for campaign #${id} on ${origin} (chain ${chainId}, realm ${realm}, account ${account}, nonce ${nonce}). ` +
      `Sign only on ${origin}: this signature unlocks the gift links of campaign #${id}, so never sign it for another site. ` +
      'It is not a transaction and costs nothing.'
    );
  }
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
 * v3 and v4: master = sha256("coo:master:v<N>|" ‖ r ‖ s) over the 64-byte
 * compact signature with s in its low form. An ECDSA signature (r, s) is
 * equally valid as (r, n − s); taking the low one makes the master the same
 * for either form, whatever a wallet version returns. Throws on bytes that
 * are not a compact secp256k1 signature.
 */
export function canonicalMasterFromSignature(signatureB64: string, version: 3 | 4 = 3): Uint8Array {
  const sig = secp256k1.Signature.fromBytes(fromBase64(signatureB64), 'compact');
  const low = sig.hasHighS() ? new secp256k1.Signature(sig.r, secp256k1.Point.CURVE().n - sig.s) : sig;
  return sha256(concatBytes(utf8Encode(`coo:master:v${version}|`), low.toBytes('compact')));
}

/** The master key of a link-key version from the wallet's signature of its message. */
export function masterForVersion(version: KeyVersion, signatureB64: string): Uint8Array {
  return version === 3 || version === 4 ? canonicalMasterFromSignature(signatureB64, version) : masterFromSignature(signatureB64);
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
