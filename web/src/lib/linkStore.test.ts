import { describe, expect, it } from 'vitest';

import { LinkStore, toCsv } from './linkStore';

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe('LinkStore', () => {
  it('tracks pending and registered keys per campaign', () => {
    const s = new LinkStore('dev', 'gno.land/r/jinoosss/coo', memory());
    s.addPending('1', [
      { seed: 'a', pubKey: '01' },
      { seed: 'b', pubKey: '02' },
    ]);
    s.addPending('2', [{ seed: 'c', pubKey: '03' }]);
    expect(s.markRegistered('1', ['01']).map((l) => l.registered)).toEqual([true, false]);
    expect(s.syncRegistered('1', new Set(['02'])).every((l) => l.registered)).toBe(true);
    expect(s.load('2')).toHaveLength(1);
  });

  it('drops only the given unregistered keys', () => {
    const s = new LinkStore('dev', 'gno.land/r/jinoosss/coo', memory());
    s.addPending('1', [
      { seed: 'a', pubKey: '01', index: 0, account: 'g1alice' },
      { seed: 'b', pubKey: '02', index: 1, account: 'g1bob' },
      { seed: 'c', pubKey: '03', index: 2 },
    ]);
    s.markRegistered('1', ['03']);
    expect(s.load('1')[0]!.account).toBe('g1alice');
    expect(s.dropUnregistered('1', ['02', '03']).map((l) => l.pubKey)).toEqual(['01', '03']);
  });

  it('writes RFC 4180 CSV', () => {
    expect(toCsv([['a', 'b,c'], ['say "hi"', 'x']])).toBe('a,"b,c"\n"say ""hi""",x\n');
  });
});
