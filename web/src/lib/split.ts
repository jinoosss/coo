/**
 * Random ("red envelope") split of `total` into `n` positive amounts. Uses
 * the double-average method: each draw is uniform in [1, 2 × remaining
 * average), so amounts vary but none is zero and they sum exactly to total.
 */
export function randomSplit(total: bigint, n: number, rand: (maxExclusive: bigint) => bigint = cryptoRand): bigint[] {
  if (n < 1) return [];
  if (total < BigInt(n)) throw new Error(`cannot split ${total} into ${n} positive amounts`);
  const out: bigint[] = [];
  let left = total;
  for (let k = n; k > 1; k--) {
    const avg = left / BigInt(k);
    const max = min(avg * 2n, left - BigInt(k - 1)); // keep at least 1 for each remaining link
    const v = max <= 1n ? 1n : 1n + rand(max - 1n);
    out.push(v);
    left -= v;
  }
  out.push(left);
  return shuffle(out, rand);
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);

function shuffle<T>(a: T[], rand: (m: bigint) => bigint): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Number(rand(BigInt(i + 1)));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** Uniform in [0, maxExclusive) from crypto.getRandomValues (rejection sampling). */
export function cryptoRand(maxExclusive: bigint): bigint {
  if (maxExclusive <= 1n) return 0n;
  const bits = maxExclusive.toString(2).length;
  const bytes = Math.ceil(bits / 8);
  const mask = (1n << BigInt(bits)) - 1n;
  for (;;) {
    const b = crypto.getRandomValues(new Uint8Array(bytes));
    let v = 0n;
    for (const x of b) v = (v << 8n) | BigInt(x);
    v &= mask;
    if (v < maxExclusive) return v;
  }
}

/**
 * The least a sealed-mode TopUp adding n gifts must add to the pot, so that
 * every gift can still hold at least 1 unit. The realm checks the whole pot
 * against every gift (pot + added ≥ maxClaims + n); the links already made
 * hold amounts of their own, so the part of the pot not yet split off
 * (unallocated, known only to the creator's browser; null when unknown) must
 * also cover the gifts still to make (openSlots) plus the n new ones.
 */
export function randomTopUpMinPot(c: { pot: bigint; maxClaims: number }, n: number, openSlots: number, unallocated: bigint | null): bigint {
  if (n <= 0) return 0n;
  const realm = BigInt(c.maxClaims + n) - c.pot;
  const local = unallocated === null ? 0n : BigInt(Math.max(0, openSlots) + n) - unallocated;
  const m = realm > local ? realm : local;
  return m > 0n ? m : 0n;
}
