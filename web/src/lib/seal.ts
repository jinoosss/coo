/**
 * Sealed amounts (lucky gifts). The chain stores per link only
 *
 *   seal = commit (32 hex) ‖ ciphertext (16 hex)
 *   commit     = sha256("coo:seal:v1|<campaignId>|<pubKey>|<amount>|<salt>")[:16]
 *   ciphertext = uint64be(amount) XOR pad
 *   salt ‖ pad = HMAC-SHA256(link secret, "coo:seal:v1|<campaignId>")[0:16], [16:24]
 *
 * so the amount is hidden until the claim. The link holder (and the creator,
 * who derives the secrets) decrypts it; the claim reveals amount + salt and the
 * realm checks them against commit (coo.SealCommit).
 */
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { fromHex, toHex, utf8Encode } from './bytes';
import { decodeSeed } from './coo';

export const SEAL_HEX = 48;
const COMMIT_HEX = 32;

function sealKey(secret: string, campaignId: string): { salt: string; pad: Uint8Array } {
  const k = hmac(sha256, decodeSeed(secret), utf8Encode(`coo:seal:v1|${BigInt(campaignId)}`));
  return { salt: toHex(k.slice(0, 16)), pad: k.slice(16, 24) };
}

/** Must stay identical to coo.SealCommit. */
export function sealCommit(campaignId: string, pubKey: string, amount: bigint, salt: string): string {
  return toHex(sha256(utf8Encode(`coo:seal:v1|${BigInt(campaignId)}|${pubKey}|${amount}|${salt}`)).slice(0, COMMIT_HEX / 2));
}

function xor8(a: Uint8Array, b: Uint8Array): Uint8Array {
  return a.map((v, i) => v ^ b[i]!);
}

/** The seal registered with AddLinks for a link paying `amount`. */
export function sealAmount(campaignId: string, pubKey: string, secret: string, amount: bigint): string {
  if (amount <= 0n || amount >= 2n ** 63n) throw new Error('sealed amounts must be positive int64 values');
  const { salt, pad } = sealKey(secret, campaignId);
  const plain = new Uint8Array(8);
  new DataView(plain.buffer).setBigUint64(0, amount);
  return sealCommit(campaignId, pubKey, amount, salt) + toHex(xor8(plain, pad));
}

export interface OpenedSeal {
  amount: bigint;
  salt: string;
}

/** Decrypts and checks a seal with the link secret; null if it does not open. */
export function openSeal(campaignId: string, pubKey: string, secret: string, seal: string): OpenedSeal | null {
  if (seal.length !== SEAL_HEX) return null;
  const { salt, pad } = sealKey(secret, campaignId);
  const plain = xor8(fromHex(seal.slice(COMMIT_HEX)), pad);
  const amount = new DataView(plain.buffer, plain.byteOffset, 8).getBigUint64(0);
  if (amount <= 0n || sealCommit(campaignId, pubKey, amount, salt) !== seal.slice(0, COMMIT_HEX)) return null;
  return { amount, salt };
}
