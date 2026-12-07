/**
 * Adena SignArbitrary document (ADR-036 variant). Byte-identical to
 * adena-module `makeArbitraryMessageDoc` / `getArbitraryMessageSignBytes`, so
 * the dev wallet and Adena produce the same signature for the same key.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { fromBase64, toBase64, utf8Encode } from './bytes';
import { encodeCharacterSet, sortedJsonStringify } from './json';
import { pubKeyToAddress } from './keys';

export interface ArbitrarySignDoc {
  chain_id: string;
  account_number: string;
  sequence: string;
  fee: { amount: never[]; gas: string };
  msgs: { type: string; value: { signer: string; data: string } }[];
  memo: string;
}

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
 * Whether sig is account's signature of data on chainId: the public key
 * belongs to account, and the secp256k1 signature is valid over the exact
 * sign bytes this app expects (makeArbitrarySignDoc). A wallet that signed
 * another document, with another account, or returned garbage fails.
 */
export function verifyArbitrary(chainId: string, account: string, data: string, sig: ArbitrarySignature): boolean {
  const pub = compressedPubKey(sig.pubKey?.value ?? '');
  if (!pub) return false;
  try {
    if (pubKeyToAddress(pub) !== account) return false;
    const signature = fromBase64(sig.signature);
    if (signature.length !== 64) return false;
    const digest = sha256(arbitrarySignBytes(makeArbitrarySignDoc(chainId, account, data)));
    return secp256k1.verify(signature, digest, pub, { prehash: false, lowS: false, format: 'compact' });
  } catch {
    return false;
  }
}
