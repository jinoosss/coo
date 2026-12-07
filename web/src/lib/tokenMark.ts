/**
 * How a token is drawn as a small coin (the seal on a flying pigeon's letter).
 * Tokens carry no logo on chain, so GNOT gets a fixed green coin with a leaf
 * and every GRC20 a coin in a colour picked from its key, with the first
 * letter of its symbol. The same token always looks the same.
 */
export type TokenMark = { kind: 'native' } | { kind: 'letter'; letter: string; hue: number };

export function tokenMark(asset: string, symbol: string): TokenMark {
  if (asset === 'ugnot') return { kind: 'native' };
  const letter = (symbol.match(/[A-Za-z0-9]/)?.[0] ?? '?').toUpperCase();
  // FNV-1a over the asset key: cheap and stable across sessions.
  let h = 0x811c9dc5;
  for (let i = 0; i < asset.length; i++) {
    h ^= asset.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return { kind: 'letter', letter, hue: h % 360 };
}
