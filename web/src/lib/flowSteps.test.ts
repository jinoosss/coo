import { describe, expect, it } from 'vitest';

import { currentStep, planFlow, setStep, walletApprovals, walletAsk, withLive } from './flowSteps';

describe('campaign setup steps', () => {
  it('lists a new campaign: create, sign, register, done', () => {
    const steps = planFlow({ created: false, parts: [10], signed: false, links: 10, linksPerTx: 100, shared: false });
    expect(steps.map((s) => s.id)).toEqual(['create', 'sign', 'register-0', 'done']);
    expect(steps[0]).toMatchObject({ gifts: 10, state: 'todo' });
    expect(steps[2]).toMatchObject({ links: { from: 1, to: 10 } });
    expect(walletApprovals(steps)).toBe(3);
    expect(steps.map((s) => walletAsk(s.kind))).toEqual(['transaction', 'signature', 'transaction', null]);
  });

  it('registers many links one transaction per hundred', () => {
    const steps = planFlow({ created: false, parts: [250], signed: false, links: 250, linksPerTx: 100, shared: false });
    expect(steps.filter((s) => s.kind === 'register').map((s) => s.links)).toEqual([
      { from: 1, to: 100 },
      { from: 101, to: 200 },
      { from: 201, to: 250 },
    ]);
    expect(walletApprovals(steps)).toBe(5);
  });

  it('builds a large QR campaign in parts, then its one QR', () => {
    const steps = planFlow({ created: false, parts: [750, 750, 750, 750], signed: false, links: 1, linksPerTx: 100, shared: true });
    expect(steps.map((s) => s.id)).toEqual(['create', 'topUp-0', 'topUp-1', 'topUp-2', 'sign', 'register-0', 'done']);
    expect(steps[0]!.gifts).toBe(750);
    expect(steps[2]).toMatchObject({ gifts: 750, part: { i: 2, of: 3 } });
    expect(steps[5]).toMatchObject({ qr: true, links: { from: 1, to: 1 } });
    expect(walletApprovals(steps)).toBe(6);
  });

  it('resumes a campaign whose setup stopped midway', () => {
    // On chain with 1500 of 3000 gifts, no QR yet, the link key already signed in this session.
    const steps = planFlow({ created: true, parts: [750, 750], signed: true, links: 1, linksPerTx: 100, shared: true });
    expect(steps.map((s) => [s.id, s.state])).toEqual([
      ['create', 'done'],
      ['topUp-0', 'todo'],
      ['topUp-1', 'todo'],
      ['sign', 'done'],
      ['register-0', 'todo'],
      ['done', 'todo'],
    ]);
    expect(currentStep(steps)!.id).toBe('topUp-0');
    expect(walletApprovals(steps)).toBe(3);
    // Nothing left: everything done.
    const finished = planFlow({ created: true, parts: [], signed: false, links: 0, linksPerTx: 100, shared: true });
    expect(finished.map((s) => s.state)).toEqual(['done', 'done']);
    expect(currentStep(finished)).toBeNull();
  });

  it('moves a step through its states and resumes from a failure', () => {
    const plan = planFlow({ created: false, parts: [3], signed: false, links: 3, linksPerTx: 100, shared: false });
    let live = {};
    live = setStep(live, 'create', 'preparing');
    live = setStep(live, 'create', 'wallet');
    live = setStep(live, 'create', 'confirming');
    live = setStep(live, 'create', 'done', { txHash: 'ABC' });
    live = setStep(live, 'sign', 'wallet');
    live = setStep(live, 'sign', 'failed', { error: 'Request rejected in Adena.' });
    let steps = withLive(plan, live);
    expect(steps.map((s) => s.state)).toEqual(['done', 'failed', 'todo', 'todo']);
    expect(steps[0]!.txHash).toBe('ABC');
    expect(currentStep(steps)).toMatchObject({ id: 'sign', state: 'failed', error: 'Request rejected in Adena.' });
    // Retrying the step clears its error.
    live = setStep(live, 'sign', 'wallet');
    steps = withLive(plan, live);
    expect(steps[1]).toMatchObject({ state: 'wallet' });
    expect(steps[1]!.error).toBeUndefined();
  });
});
