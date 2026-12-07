import { describe, expect, it } from 'vitest';

import { tokenMark } from './tokenMark';

describe('tokenMark', () => {
  it('draws GNOT as the native coin', () => {
    expect(tokenMark('ugnot', 'GNOT')).toEqual({ kind: 'native' });
  });

  it('gives a GRC20 the first letter of its symbol and a stable colour', () => {
    const a = tokenMark('gno.land/r/demo/foo.FOO', 'foo');
    expect(a).toEqual(tokenMark('gno.land/r/demo/foo.FOO', 'foo'));
    expect(a.kind === 'letter' && a.letter).toBe('F');
    expect(a.kind === 'letter' && a.hue >= 0 && a.hue < 360).toBe(true);
    expect(tokenMark('gno.land/r/demo/bar.BAR', 'BAR')).not.toEqual(tokenMark('gno.land/r/demo/baz.BAR', 'BAR'));
  });

  it('skips leading symbols and falls back to a question mark', () => {
    expect(tokenMark('x.$usd', '$usd')).toMatchObject({ letter: 'U' });
    expect(tokenMark('x.', '')).toMatchObject({ letter: '?' });
  });
});
