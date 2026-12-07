import { describe, expect, it, vi } from 'vitest';

import { canStart, mayHaveLanded, pollCreated, settleCreate } from './createOutcome';
import { ChainError, TxOutcomeUnknown } from './errors';
import { GasPriceTooHigh } from './fee';

const noWait = async () => {};

/** A lookup by nonce that finds the campaign on the given call (1-based), or never. */
function finder(foundOn: number | null, id = '42') {
  let calls = 0;
  const find = vi.fn(async () => {
    calls++;
    if (calls === 1 && foundOn === null) throw new Error('flaky');
    return foundOn !== null && calls >= foundOn ? id : null;
  });
  return find;
}

describe('creating a campaign once', () => {
  it('takes the id from the transaction result without a lookup', async () => {
    const find = finder(1);
    const o = await settleCreate({ sent: { hash: 'H', height: '9', data: '(7 uint64)' }, find, wait: noWait });
    expect(o).toEqual({ kind: 'created', id: '7', hash: 'H' });
    expect(find).not.toHaveBeenCalled();
    expect(canStart(o)).toBe(false);
  });

  it('looks the campaign up by nonce when the result has no id', async () => {
    const find = finder(5);
    const o = await settleCreate({ sent: { hash: 'H', height: '9' }, find, wait: noWait });
    expect(o).toEqual({ kind: 'created', id: '42', hash: 'H' });
    expect(find).toHaveBeenCalledTimes(5);
  });

  it('keeps a sent form locked when the campaign cannot be found', async () => {
    const find = finder(null);
    const o = await settleCreate({ sent: { hash: 'H', height: '9', data: 'garbage' }, find, tries: 4, wait: noWait });
    expect(o).toEqual({ kind: 'unknown', hash: 'H' });
    expect(canStart(o)).toBe(false);
    expect(find).toHaveBeenCalledTimes(4);
  });

  it('looks for the campaign when the wallet failed after it may have broadcast', async () => {
    const found = await settleCreate({ sent: null, error: new TxOutcomeUnknown('timeout', { txHash: 'H2' }), find: finder(3), wait: noWait });
    expect(found).toEqual({ kind: 'created', id: '42', hash: 'H2' });
    const lost = await settleCreate({ sent: null, error: new TxOutcomeUnknown('timeout'), find: finder(null), tries: 3, wait: noWait });
    expect(lost).toEqual({ kind: 'unknown', hash: null });
    expect(canStart(lost)).toBe(false);
  });

  it('lets the form start again only when nothing was sent', async () => {
    for (const error of [new Error('Request rejected'), new ChainError('Transaction failed', { txHash: 'H' }), new GasPriceTooHigh({ amount: 10n, gas: 1000n, denom: 'ugnot' }, 3_000_000n)]) {
      expect(mayHaveLanded(error)).toBe(false);
      const find = finder(1);
      const o = await settleCreate({ sent: null, error, find, wait: noWait });
      expect(o).toEqual({ kind: 'open' });
      expect(canStart(o)).toBe(true);
      expect(find).not.toHaveBeenCalled();
    }
    expect(canStart(null)).toBe(true);
  });

  it('polls for about 30 seconds by default', async () => {
    const waits: number[] = [];
    const id = await pollCreated(async () => null, { wait: async (ms) => void waits.push(ms) });
    expect(id).toBeNull();
    expect(waits.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(28_000);
  });
});
