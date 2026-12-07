/**
 * Proof of work for shared (one QR, many recipients) links, mirrored from
 * keeper/internal/service/guard.go: find a nonce such that
 * sha256("coo:pow:v1|<challenge>|<recipient>|<nonce>") starts with `bits` zero bits.
 */
import { sha256 } from '@noble/hashes/sha2.js';

import { toHex, utf8Encode } from './bytes';

export function powMessage(challenge: string, recipient: string, nonce: string): string {
  return `coo:pow:v1|${challenge}|${recipient}|${nonce}`;
}

export function leadingZeroBits(h: Uint8Array): number {
  let n = 0;
  for (const x of h) {
    if (x === 0) {
      n += 8;
      continue;
    }
    return n + Math.clz32(x) - 24;
  }
  return n;
}

export function powOk(challenge: string, recipient: string, nonce: string, bits: number): boolean {
  return leadingZeroBits(sha256(utf8Encode(powMessage(challenge, recipient, nonce)))) >= bits;
}

/** The hardest challenge solved: 2^24 tries on average, a few minutes on a
 * phone. The keeper picks the bits (default 18); a compromised or
 * misconfigured keeper must not be able to spin the tab forever. */
export const MAX_POW_BITS = 24;

/** Solves in slices so the page stays responsive; onProgress gets the tries
 * so far. Aborting the signal stops it. */
export async function solvePow(
  challenge: string,
  recipient: string,
  bits: number,
  opts: { signal?: AbortSignal; onProgress?: (tries: number) => void; slice?: number } = {},
): Promise<string> {
  if (!Number.isInteger(bits) || bits < 0 || bits > MAX_POW_BITS) throw new RangeError(`proof of work of ${bits} bits refused (max ${MAX_POW_BITS})`);
  const slice = opts.slice ?? 4000;
  opts.signal?.throwIfAborted();
  for (let i = 0; ; ) {
    const end = i + slice;
    for (; i < end; i++) {
      const nonce = i.toString();
      if (powOk(challenge, recipient, nonce, bits)) return nonce;
    }
    opts.signal?.throwIfAborted();
    opts.onProgress?.(i);
    await new Promise((r) => setTimeout(r, 0));
  }
}

/**
 * The Turnstile cData of a shared claim: lowercase hex SHA-256 of the exact
 * challenge the keeper issued for it (64 characters). The keeper accepts a
 * Turnstile token only with the cData of the challenge sent in the same
 * request, so a solved check cannot be moved to another claim.
 */
export function challengeCData(challenge: string): string {
  return toHex(sha256(utf8Encode(challenge)));
}
