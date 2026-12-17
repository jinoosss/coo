/**
 * What search engines may index. Only the mainnet site is meant to be
 * found: a build for any other chain (dev, testnets) sends
 * X-Robots-Tag: noindex on every page, so a staging copy never competes
 * with the real site. Claim, manage and print pages are never indexed, on
 * any chain (public/_headers).
 */

/** The chain id of gno.land mainnet. */
export const MAINNET_CHAIN_ID = 'gnoland-1';

/** Whether a build for this chain may be indexed: mainnet only. */
export function indexable(chainId: string | undefined): boolean {
  return chainId?.trim() === MAINNET_CHAIN_ID;
}

const SITE_RULE = /^\/\*[ \t]*\r?\n/m;

/** dist/_headers: on a build that may not be indexed, the site rule (/*) also sends X-Robots-Tag: noindex. */
export function applyRobots(headers: string, canIndex: boolean): string {
  if (!SITE_RULE.test(headers)) throw new Error('_headers has no "/*" rule');
  return canIndex ? headers : headers.replace(SITE_RULE, (line) => `${line}  X-Robots-Tag: noindex, nofollow\n`);
}

/**
 * dist/robots.txt. Crawling stays allowed everywhere so crawlers read the
 * noindex headers; on mainnet it names the sitemap when the site origin is
 * known. Without the file, the host would answer /robots.txt with index.html.
 */
export function robotsTxt(canIndex: boolean, origin: string): string {
  const lines = canIndex ? [] : ['# Not mainnet: every page is sent with X-Robots-Tag: noindex.'];
  lines.push('User-agent: *', 'Allow: /');
  if (canIndex && origin) lines.push(`Sitemap: ${origin}/sitemap.xml`);
  return `${lines.join('\n')}\n`;
}

/** dist/sitemap.xml (mainnet, with the site origin known): the home page, the only page made for search. */
export function sitemapXml(origin: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    `  <url><loc>${origin}/</loc></url>`,
    '</urlset>',
    '',
  ].join('\n');
}
