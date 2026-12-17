/**
 * Adena SignArbitrary documents (ADR-036 variants), byte-identical to
 * adena-module `makeArbitraryMessageDoc` / `getArbitraryMessageSignBytes`, so
 * the dev wallet and Adena produce the same signature for the same key.
 *
 * - sign-data (Adena 1.24 and later, tm2 `std.SignDataPayload`): the message
 *   holds the text itself, the origin of the requesting page (set by the
 *   wallet from the browser, not by the page) and a purpose the page names.
 *   Adena refuses a request without a purpose.
 * - legacy (Adena up to 1.23): the message holds the text in base64 and
 *   nothing else. Only campaigns made before sign-data (link keys v1 to v3)
 *   sign it; a current Adena cannot.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { fromBase64, toBase64, utf8Encode } from './bytes';
import { encodeCharacterSet, sortedJsonStringify } from './json';
import { pubKeyToAddress } from './keys';

/** The message value: legacy { signer, data (base64) }, or sign-data with origin and purpose. */
export type ArbitraryMsgValue = { signer: string; data: string } | { signer: string; data: string; origin: string; purpose: string };

export interface ArbitrarySignDoc {
  chain_id: string;
  account_number: string;
  sequence: string;
  fee: { amount: never[]; gas: string };
  msgs: { type: string; value: ArbitraryMsgValue }[];
  memo: string;
}

/**
 * A sign-data request: the text, the use the app names (1-64 of
 * A-Z a-z 0-9 . _ / -), and the origin the wallet will bind, which is the
 * page's own (location.origin).
 */
export interface SignDataRequest {
  data: string;
  purpose: string;
  origin: string;
}

/** The purposes Coo signs for. A signature for one never serves the other. */
export const SIGN_PURPOSE = {
  /** A campaign's link master key (link keys v4). */
  linkKeys: 'coo/link-keys',
  /** A creator session (creatorSession.ts). */
  signIn: 'coo/sign-in',
} as const;

export interface ArbitrarySignature {
  pubKey: { typeUrl: string; value: string };
  /** base64 64-byte compact secp256k1 signature */
  signature: string;
}

export function makeArbitrarySignDoc(chainId: string, signer: string, data: string): ArbitrarySignDoc {
  return {
    chain_id: chainId,
    account_number: '0',
    sequence: '0',
    fee: { amount: [], gas: '0' },
    msgs: [{ type: 'sign/MsgSignData', value: { signer, data: toBase64(utf8Encode(data)) } }],
    memo: '',
  };
}

export function makeSignDataDoc(chainId: string, signer: string, req: SignDataRequest): ArbitrarySignDoc {
  return {
    chain_id: chainId,
    account_number: '0',
    sequence: '0',
    fee: { amount: [], gas: '0' },
    msgs: [{ type: 'sign/MsgSignData', value: { signer, data: req.data, origin: req.origin, purpose: req.purpose } }],
    memo: '',
  };
}

export function arbitrarySignBytes(doc: ArbitrarySignDoc): Uint8Array {
  return utf8Encode(encodeCharacterSet(sortedJsonStringify(doc)));
}

/** The 33-byte compressed key of a signature's pubKey (raw, or wrapped in its amino/proto field). */
function compressedPubKey(value: string): Uint8Array | null {
  let b: Uint8Array;
  try {
    b = fromBase64(value);
  } catch {
    return null;
  }
  if (b.length === 35 && b[0] === 0x0a && b[1] === 0x21) b = b.slice(2);
  return b.length === 33 ? b : null;
}

/**
 * Whether sig is account's signature of doc: the public key belongs to
 * account, and the secp256k1 signature is valid over doc's exact sign bytes.
 * A wallet that signed another document, with another account, or returned
 * garbage fails.
 */
function verifyDoc(account: string, doc: ArbitrarySignDoc, sig: ArbitrarySignature): boolean {
  const pub = compressedPubKey(sig.pubKey?.value ?? '');
  if (!pub) return false;
  try {
    if (pubKeyToAddress(pub) !== account) return false;
    const signature = fromBase64(sig.signature);
    if (signature.length !== 64) return false;
    const digest = sha256(arbitrarySignBytes(doc));
    return secp256k1.verify(signature, digest, pub, { prehash: false, lowS: false, format: 'compact' });
  } catch {
    return false;
  }
}

/** Whether sig is account's legacy signature of data on chainId (makeArbitrarySignDoc). */
export function verifyArbitrary(chainId: string, account: string, data: string, sig: ArbitrarySignature): boolean {
  return verifyDoc(account, makeArbitrarySignDoc(chainId, account, data), sig);
}

/**
 * Whether sig is account's sign-data signature of req on chainId
 * (makeSignDataDoc). A wallet that signed the legacy document (Adena up to
 * 1.23), for another origin or for another purpose fails.
 */
export function verifySignData(chainId: string, account: string, req: SignDataRequest, sig: ArbitrarySignature): boolean {
  return verifyDoc(account, makeSignDataDoc(chainId, account, req), sig);
}
