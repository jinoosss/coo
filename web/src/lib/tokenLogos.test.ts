import { describe, expect, it } from 'vitest';

import { TOKEN_RESOURCE } from './csp';
import { parseTokenList } from './tokenLogos';

describe('parseTokenList', () => {
  it('maps token paths to logo URLs inside the token repository', () => {
    const m = parseTokenList([
      { token_path: 'gno.land/r/gnoswap/gns.GNS', image: '/grc20/images/gno_land_r_gnoswap_gns.svg' },
      { token_path: 'gno.land/r/demo/defi/foo20.FOO', image: '' },
      { token_path: 'gno.land/r/x/evil.EVIL', image: '/../../../evil.svg' },
      { token_path: 'gno.land/r/x/far.FAR', image: 'https://elsewhere.example/far.svg' },
      { image: '/grc20/images/no_path.svg' },
    ]);
    expect([...m]).toEqual([['gno.land/r/gnoswap/gns.GNS', `${TOKEN_RESOURCE}grc20/images/gno_land_r_gnoswap_gns.svg`]]);
  });

  it('is empty for anything but a list', () => {
    expect(parseTokenList(null).size).toBe(0);
    expect(parseTokenList({ tokens: [] }).size).toBe(0);
  });
});
