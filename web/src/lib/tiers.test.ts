import { describe, expect, it } from 'vitest';

import { displayMode, groupAmounts, isTiers, tierTotals, toStoredTiers } from './tiers';

describe('gifts by amount', () => {
  it('sums a plan and lists one amount per link, biggest first', () => {
    const r = tierTotals(
      [
        { amount: '1', count: '7' },
        { amount: '10', count: '1' },
        { amount: '5', count: '2' },
      ],
      6,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.count).toBe(10);
    expect(r.pot).toBe(27_000_000n);
    expect(r.amounts.slice(0, 3)).toEqual([10_000_000n, 5_000_000n, 5_000_000n]);
    expect(r.amounts).toHaveLength(10);
    expect(r.amounts.reduce((a, b) => a + b, 0n)).toBe(r.pot);
  });

  it('points at the first row that cannot be used', () => {
    expect(tierTotals([], 6)).toMatchObject({ ok: false, problem: 'empty' });
    expect(tierTotals([{ amount: '1', count: '1' }, { amount: '0.0000001', count: '1' }], 6)).toMatchObject({ ok: false, problem: 'amount', row: 1 });
    expect(tierTotals([{ amount: '1', count: '0' }], 6)).toMatchObject({ ok: false, problem: 'count', row: 0 });
    expect(tierTotals([{ amount: '', count: '2' }], 6)).toMatchObject({ ok: false, problem: 'amount', row: 0 });
    expect(tierTotals([{ amount: '1.5', count: '2' }], 0)).toMatchObject({ ok: false, problem: 'amount' });
  });

  it('refuses a plan of more links than a campaign holds without expanding it', () => {
    expect(tierTotals([{ amount: '1', count: '100000000000000000000000' }], 6)).toMatchObject({ ok: false, problem: 'tooMany', row: 0 });
    expect(tierTotals([{ amount: '1', count: '6000' }, { amount: '2', count: '5000' }], 6)).toMatchObject({ ok: false, problem: 'tooMany', row: 1 });
    expect(tierTotals([{ amount: '1', count: '10000' }], 6)).toMatchObject({ ok: true, count: 10_000 });
  });

  it('groups amounts and keeps plans in base units', () => {
    expect(groupAmounts([1n, 5n, 1n, 10n])).toEqual([
      { amount: 10n, count: 1 },
      { amount: 5n, count: 1 },
      { amount: 1n, count: 2 },
    ]);
    expect(toStoredTiers([{ amount: '2.5', count: '3' }], 6)).toEqual([{ amount: '2500000', count: 3 }]);
  });

  it('is a sealed-mode campaign with the tiers flag', () => {
    expect(isTiers({ mode: 'sealed', options: 'pin,tiers,k2=00' })).toBe(true);
    expect(isTiers({ mode: 'sealed', options: 'k2=00' })).toBe(false);
    expect(isTiers({ mode: 'fixed', options: 'tiers' })).toBe(false);
    expect(displayMode({ mode: 'sealed', options: 'tiers' })).toBe('tiers');
    expect(displayMode({ mode: 'sealed', options: 'pin' })).toBe('lucky');
    expect(displayMode({ mode: 'shared', options: '' })).toBe('shared');
  });
});
