import { describe, expect, it } from 'vitest';

import { linkOrigin, siteOriginOf } from './siteOrigin';

describe('site origin', () => {
  it('normalizes VITE_SITE_ORIGIN', () => {
    expect(siteOriginOf(undefined)).toBeNull();
    expect(siteOriginOf('  ')).toBeNull();
    expect(siteOriginOf('https://coo.example/')).toBe('https://coo.example');
    expect(siteOriginOf('not a url')).toBe('not a url'); // matches no page: link keys stay blocked
  });

  it('pins links to the site and blocks link keys elsewhere', () => {
    expect(linkOrigin(null, 'https://preview.workers.dev')).toEqual({ origin: 'https://preview.workers.dev', canonical: true });
    expect(linkOrigin('https://coo.example', 'https://coo.example')).toEqual({ origin: 'https://coo.example', canonical: true });
    expect(linkOrigin('https://coo.example', 'https://x.workers.dev')).toEqual({ origin: 'https://coo.example', canonical: false });
  });
});
