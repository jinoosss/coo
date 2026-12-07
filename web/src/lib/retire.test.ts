import { describe, expect, it } from 'vitest';

import { CLOSE_GAS, cooCalls } from './coo';
import { planRetire, purgeEntriesBound, purgePageGas, RetireBehind, runRetire } from './retire';
import type { SimResult } from './simulate';
import type { ContractCall } from './signer';

const REALM = 'gno.land/r/jinoosss/coo';
const camp = (o: Partial<{ closed: boolean; linkCount: number }> = {}) => ({
  id: '7',
  closed: false,
  purged: false,
  linkCount: 10,
  ...o,
});

/** A chain whose campaign has `pages` Purge pages left; Close costs 14M, a page 8M. */
function chain(pages: number, opts: { creator?: boolean; noKey?: boolean } = {}) {
  const seen: string[][] = [];
  const sim = async (calls: ContractCall[], gas: number): Promise<SimResult | null> => {
    seen.push(calls.map((c) => c.func));
    if (opts.noKey) return { ok: false, gasUsed: 0, error: 'PubKey not found', type: '/std.InvalidPubKeyError', log: '', failedMsg: null };
    let used = 0;
    let left = pages;
    const data: string[] = [];
    for (const [i, c] of calls.entries()) {
      if (c.func === 'Close') {
        if (opts.creator === false) return { ok: false, gasUsed: used, error: 'VM panic: coo: unauthorized: only the creator', type: '/abci.StringError', log: '', failedMsg: i };
        used += 14_000_000;
        data.push('(0 int64)');
      } else {
        if (left === 0) return { ok: false, gasUsed: used, error: 'VM panic: coo: inactive: campaign storage is already purged', type: '/abci.StringError', log: '', failedMsg: i };
        left--;
        used += 8_000_000;
        data.push(`(${left === 0} bool)`);
      }
      if (used > gas) return { ok: false, gasUsed: gas, error: 'out of gas', type: '/std.OutOfGasError', log: '', failedMsg: null };
    }
    return { ok: true, gasUsed: used, data: data.join('\n\n') + '\n\n' };
  };
  return { sim, seen };
}

describe('ending a campaign', () => {
  it('closes and purges a small campaign in one simulated transaction', async () => {
    const { sim } = chain(1);
    const p = await planRetire(camp(), REALM, 1_500_000_000, sim);
    expect(p.calls.map((c) => c.func)).toEqual(['Close', 'Purge']);
    expect(p.calls[1]!.args).toEqual(['7', '0']);
    expect(p).toMatchObject({ purges: 1, done: true, simulated: true, gasWanted: Math.ceil(22_000_000 * 1.25) + 2_000_000 });
  });

  it('never sends a Purge past the end of the storage', async () => {
    // The bound expects 4 pages (10k links); the chain has 3 left.
    const { sim, seen } = chain(3);
    const p = await planRetire(camp({ closed: true, linkCount: 6000 }), REALM, 1_500_000_000, sim);
    expect(p.calls.map((c) => c.func)).toEqual(['Purge', 'Purge', 'Purge']);
    expect(p.done).toBe(true);
    expect(seen).toHaveLength(2);
  });

  it('keeps each transaction under the cap, leaving the rest for the next one', async () => {
    const { sim } = chain(7);
    const cap = CLOSE_GAS + 3 * purgePageGas(100);
    const p = await planRetire(camp({ linkCount: 10_000 }), REALM, cap, sim);
    expect(p.purges).toBe(3);
    expect(p.done).toBe(false);
    expect(p.gasWanted).toBeLessThanOrEqual(cap);
  });

  it('refuses what the realm would refuse', async () => {
    const { sim } = chain(1, { creator: false });
    await expect(planRetire(camp(), REALM, 1_500_000_000, sim)).rejects.toThrow(/unauthorized/);
  });

  it('falls back to one page with fixed limits when it cannot simulate', async () => {
    for (const sim of [chain(1, { noKey: true }).sim, async () => null]) {
      const p = await planRetire(camp(), REALM, 1_500_000_000, sim);
      expect(p.calls.map((c) => c.func)).toEqual(['Close', 'Purge']);
      expect(p).toMatchObject({ simulated: false, gasWanted: CLOSE_GAS + purgePageGas(purgeEntriesBound(camp())) });
    }
  });

  it('bounds the storage a campaign leaves', () => {
    expect(purgeEntriesBound({ linkCount: 10_000 })).toBe(288 + 625);
    // A shared campaign of any size: one QR (its claimant sets are in the 288).
    expect(purgeEntriesBound({ linkCount: 1 })).toBe(288 + 1);
    expect(purgePageGas(100)).toBe(160_000_000);
    expect(purgePageGas(500)).toBe(160_000_000);
  });
});

describe('running the rounds that end a campaign', () => {
  /**
   * A chain with pages of storage left, read through a node that shows
   * the effects of a transaction only once synced(height) said so.
   */
  function rounds(pages: number, opts: { lagging?: boolean } = {}) {
    const chainState = { closed: false, purged: false, left: pages };
    let nodeState = { ...chainState };
    let height = 0;
    const sent: string[][] = [];
    const steps = {
      read: async () => ({ id: '7', linkCount: 10, closed: nodeState.closed, purged: nodeState.purged }),
      // One Purge page per round, after Close when the campaign looks open.
      plan: async (c: { closed: boolean }) => {
        const calls = [...(c.closed ? [] : [cooCalls.close(REALM, '7')]), cooCalls.purge(REALM, '7')];
        return { calls, gasWanted: 1, purges: 1, done: false, simulated: true };
      },
      send: async (p: { calls: ContractCall[] }) => {
        sent.push(p.calls.map((c) => c.func));
        for (const c of p.calls) {
          if (c.func === 'Close') {
            if (chainState.closed) throw new Error('coo: inactive: already closed');
            chainState.closed = true;
          } else if (--chainState.left === 0) chainState.purged = true;
        }
        return { height: String(++height) };
      },
      synced: async () => {
        if (opts.lagging) return false;
        nodeState = { ...chainState };
        return true;
      },
    };
    return { steps, sent, chainState };
  }

  it('sends Close once, then Purge until the storage is gone', async () => {
    const { steps, sent, chainState } = rounds(3);
    const memory = { closed: false };
    await runRetire(steps, memory);
    expect(sent).toEqual([['Close', 'Purge'], ['Purge'], ['Purge']]);
    expect(chainState.purged).toBe(true);
    expect(memory.closed).toBe(true);
  });

  it('stops when the node does not catch up, instead of planning against old state', async () => {
    const { steps, sent } = rounds(3, { lagging: true });
    const memory = { closed: false };
    await expect(runRetire(steps, memory)).rejects.toBeInstanceOf(RetireBehind);
    expect(sent).toEqual([['Close', 'Purge']]);
    // The node still shows the campaign open: pressing again never sends Close a second time.
    expect(memory.closed).toBe(true);
    await expect(runRetire(steps, memory)).rejects.toBeInstanceOf(RetireBehind);
    expect(sent).toEqual([['Close', 'Purge'], ['Purge']]);
  });

  it('does not count a Close that failed as landed', async () => {
    const { steps } = rounds(3);
    const memory = { closed: false };
    await expect(runRetire({ ...steps, send: async () => Promise.reject(new Error('rejected')) }, memory)).rejects.toThrow('rejected');
    expect(memory.closed).toBe(false);
  });

  it('does nothing for a campaign already gone', async () => {
    const { steps, sent } = rounds(0);
    await runRetire({ ...steps, read: async () => null }, { closed: false });
    expect(sent).toEqual([]);
  });
});
