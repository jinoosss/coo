/**
 * The page numbers a pager shows around `current` (1-based) out of `count`:
 * always the first and last, two either side of the current one, and null
 * where a run of pages is left out ("1 … 4 5 6 7 8 … 20").
 */
export function pageNumbers(current: number, count: number): (number | null)[] {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i + 1);
  const from = Math.max(2, Math.min(current - 2, count - 5));
  const to = Math.min(count - 1, Math.max(current + 2, 6));
  const out: (number | null)[] = [1];
  if (from > 2) out.push(null);
  for (let p = from; p <= to; p++) out.push(p);
  if (to < count - 1) out.push(null);
  out.push(count);
  return out;
}
