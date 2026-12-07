/** secp256k1 wallet key primitives (gno addresses, tx signatures). */
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bech32 } from '@scure/base';

export const SECP256K1_PUBKEY_TYPE_URL = '/tm.PubKeySecp256k1';

/** bech32("g", ripemd160(sha256(compressedPubKey))). */
export function pubKeyToAddress(pubKey: Uint8Array): string {
  if (pubKey.length !== 33) throw new Error(`expected a 33-byte compressed public key, got ${pubKey.length}`);
  return bech32.encode('g', bech32.toWords(ripemd160(sha256(pubKey))));
}

/**
 * True for a valid gno bech32 account address (g1…, 20 bytes) as the
 * realm takes it: lowercase only (bech32 also allows all-uppercase, which
 * the contracts refuse; normalizeAddress turns it into the lowercase form).
 */
export function isValidAddress(addr: string): boolean {
  if (addr !== addr.toLowerCase()) return false;
  try {
    const d = bech32.decode(addr as `${string}1${string}`);
    return d.prefix === 'g' && bech32.fromWords(d.words).length === 20;
  } catch {
    return false;
  }
}

/** The address as the realm takes it (trimmed, lowercase), or null when it is not one. Mixed case is refused, as bech32 does. */
export function normalizeAddress(input: string): string | null {
  const a = input.trim();
  if (a !== a.toLowerCase() && a !== a.toUpperCase()) return null;
  return isValidAddress(a.toLowerCase()) ? a.toLowerCase() : null;
}

/** The address gno gives a package: bech32("g", sha256("pkgPath:" + path)[:20]). */
export function packageAddress(pkgPath: string): string {
  return bech32.encode('g', bech32.toWords(sha256(new TextEncoder().encode(`pkgPath:${pkgPath}`)).subarray(0, 20)));
}

/** Signs sha256(bytes): RFC6979, low-S, 64-byte r||s (tm2 KeySigner format). */
export function signBytes(bytes: Uint8Array, privateKey: Uint8Array): Uint8Array {
  return secp256k1.sign(sha256(bytes), privateKey, { prehash: false, lowS: true, format: 'compact' });
}
