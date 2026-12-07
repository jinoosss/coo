import { useEffect, useState } from 'react';

import { GNOT, type AssetInfo } from './lib/amount';
import { coo } from './services';

const cache = new Map<string, Promise<AssetInfo | null>>();

/** Name/symbol/decimals of a campaign asset (cached per page load; a failed or empty lookup is retried next time). */
export function assetInfo(asset: string): Promise<AssetInfo | null> {
  if (asset === GNOT.asset) return Promise.resolve(GNOT);
  let p = cache.get(asset);
  if (!p) {
    p = coo.tokenInfo(asset).then(
      (info) => {
        if (!info) cache.delete(asset);
        return info;
      },
      () => {
        cache.delete(asset);
        return null;
      },
    );
    cache.set(asset, p);
  }
  return p;
}

/**
 * Name, symbol and decimals of a campaign asset: GNOT at once, a token's
 * once its registry entry is read, null until then (or when the lookup
 * fails). Never guessed: amounts read or typed with the wrong decimals
 * would be off by powers of ten, so callers show no amount and take none
 * while it is null.
 */
export function useAssetInfo(asset: string | undefined): AssetInfo | null {
  const [info, setInfo] = useState<AssetInfo | null>(null);
  useEffect(() => {
    if (!asset || asset === GNOT.asset) return;
    let live = true;
    void assetInfo(asset).then((i) => live && setInfo(i));
    return () => {
      live = false;
    };
  }, [asset]);
  if (!asset) return null;
  if (asset === GNOT.asset) return GNOT;
  return info?.asset === asset ? info : null;
}
