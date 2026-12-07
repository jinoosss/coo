import { useEffect, useState } from 'react';

import { config } from '../config';
import { TOKEN_RESOURCE } from './csp';

/** GNOT's logo ships with the app (public/tokens, from onbloc/gno-token-resource). */
export const GNOT_LOGO = '/tokens/ugnot.svg';

interface ListedToken {
  token_path?: unknown;
  image?: unknown;
}

/**
 * token_path → logo URL from a chain's GRC20 list in onbloc/gno-token-resource
 * (grc20/<chain id>.json). Entries without an image, or with an image path
 * that does not stay inside the repository, are left out.
 */
export function parseTokenList(json: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!Array.isArray(json)) return out;
  for (const t of json as ListedToken[]) {
    if (typeof t?.token_path !== 'string' || typeof t.image !== 'string') continue;
    const path = t.image.replace(/^\/+/, '');
    if (!/^[\w./-]+\.(svg|png|webp|jpe?g)$/i.test(path) || path.includes('..')) continue;
    out.set(t.token_path, TOKEN_RESOURCE + path);
  }
  return out;
}

let list: Promise<Map<string, string>> | null = null;

/** This chain's logos, fetched once per page load; an unknown chain or a failed fetch has none. */
function chainLogos(): Promise<Map<string, string>> {
  list ??= fetch(`${TOKEN_RESOURCE}grc20/${encodeURIComponent(config.chainId)}.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then(parseTokenList)
    .catch(() => new Map<string, string>());
  return list;
}

/** The logo of a campaign asset ("ugnot" or a GRC20 key), or null while unknown or when it has none. */
export function useTokenLogo(asset: string | null | undefined): string | null {
  const [logo, setLogo] = useState<string | null>(asset === 'ugnot' ? GNOT_LOGO : null);
  useEffect(() => {
    if (!asset) return setLogo(null);
    if (asset === 'ugnot') return setLogo(GNOT_LOGO);
    let live = true;
    setLogo(null);
    void chainLogos().then((m) => live && setLogo(m.get(asset) ?? null));
    return () => {
      live = false;
    };
  }, [asset]);
  return logo;
}
