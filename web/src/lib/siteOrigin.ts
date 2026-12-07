/**
 * The origin that link URLs and the link-key message name. Links are derived
 * from a signature over a message naming the site, so links made on a
 * preview or workers.dev address could not be recovered on the real domain.
 * VITE_SITE_ORIGIN pins the site; unset, the page's own origin is used.
 */

/** The origin of VITE_SITE_ORIGIN, or null when unset. A value that is not an
 * http(s) origin is kept as is: it matches no page, so link keys stay blocked
 * (the build refuses such a value, see buildEnv.ts). */
export function siteOriginOf(v: string | undefined): string | null {
  const s = v?.trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : s;
  } catch {
    return s;
  }
}

export interface LinkOrigin {
  /** The origin written into link URLs and the link-key message. */
  origin: string;
  /** False when the page is served from another origin than the pinned site: no link keys here. */
  canonical: boolean;
}

export function linkOrigin(site: string | null, current: string): LinkOrigin {
  return site ? { origin: site, canonical: site === current } : { origin: current, canonical: true };
}
