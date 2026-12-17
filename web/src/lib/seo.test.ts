import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { applyRobots, indexable, robotsTxt, sitemapXml } from './seo';

const HEADERS = readFileSync(new URL('../../public/_headers', import.meta.url), 'utf8');

/** The rules of a _headers file: path pattern → its indented header lines. */
function parseRules(headers: string): Map<string, string[]> {
  const rules = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of headers.split('\n')) {
    if (line.startsWith('#') || line.trim() === '') continue;
    if (!/^\s/.test(line)) rules.set(line.trim(), (current = []));
    else current?.push(line.trim());
  }
  return rules;
}

describe('seo', () => {
  it('indexes mainnet builds only', () => {
    expect(indexable('gnoland-1')).toBe(true);
    expect(indexable(' gnoland-1 ')).toBe(true);
    for (const id of ['dev', 'dev-gnoswap', 'onyx-1', '', undefined]) expect(indexable(id)).toBe(false);
  });

  it('never indexes claim, manage and print pages', () => {
    const rules = parseRules(HEADERS);
    for (const rule of ['/c/*', '/campaigns/:id/manage', '/campaigns/:id/print']) {
      expect(rules.get(rule)).toContain('X-Robots-Tag: noindex, nofollow');
    }
    expect(rules.get('/*')!.some((l) => l.startsWith('X-Robots-Tag'))).toBe(false);
  });

  it('sends noindex on every page of a build that may not be indexed', () => {
    expect(applyRobots(HEADERS, true)).toBe(HEADERS);
    expect(parseRules(applyRobots(HEADERS, false)).get('/*')).toContain('X-Robots-Tag: noindex, nofollow');
    expect(() => applyRobots('/assets/*\n  Cache-Control: no-store\n', false)).toThrow(/"\/\*" rule/);
  });

  it('writes robots.txt with the sitemap on mainnet only', () => {
    expect(robotsTxt(true, 'https://coo.example')).toBe('User-agent: *\nAllow: /\nSitemap: https://coo.example/sitemap.xml\n');
    expect(robotsTxt(true, '')).toBe('User-agent: *\nAllow: /\n');
    expect(robotsTxt(false, 'https://coo.example')).not.toContain('Sitemap');
    expect(robotsTxt(false, 'https://coo.example')).toContain('noindex');
  });

  it('lists the home page in the sitemap', () => {
    expect(sitemapXml('https://coo.example')).toContain('<loc>https://coo.example/</loc>');
  });
});
