import { describe, expect, it } from 'vitest';

import { parsePrice, parseRelayStatus, relayView, type RelayStatus } from './relay';

const ready = {
  ready: true,
  reason: '',
  keeperRole: true,
  roleCheckedAt: '1765111200',
  gasPrice: '1',
  maxGasPrice: '3',
  gasCheckedAt: '1765111230',
};
const status = (o: Record<string, unknown> = {}) => parseRelayStatus({ ...ready, ...o })!;
const none = { keeperRole: null, gasPrice: null };

describe('relay status', () => {
  it('reads the keeper status', () => {
    expect(parseRelayStatus(ready)).toEqual({
      ready: true,
      reason: '',
      keeperRole: true,
      roleCheckedAt: 1765111200,
      gasPrice: 1_000_000n,
      maxGasPrice: 3_000_000n,
      gasCheckedAt: 1765111230,
    } satisfies RelayStatus);
    expect(status({ ready: false, reason: 'gas_price_high', gasPrice: '3.5' })).toMatchObject({ ready: false, reason: 'gas_price_high', gasPrice: 3_500_000n });
    // "0" is no cap.
    expect(status({ maxGasPrice: '0' }).maxGasPrice).toBeNull();
  });

  it('takes a missing or malformed status as none (an older keeper)', () => {
    for (const raw of [undefined, null, 'ready', {}, { ready: 'yes' }]) expect(parseRelayStatus(raw)).toBeNull();
  });

  it('reads a reason it does not know, or none, as paused', () => {
    expect(status({ ready: false, reason: 'maintenance' }).reason).toBe('paused');
    expect(status({ ready: false, reason: '' }).reason).toBe('paused');
    expect(status({ ready: true, reason: 'gas_price_high' }).reason).toBe('');
  });

  it('parses prices in ugnot per 1000 gas, scaled by 10^6', () => {
    expect(parsePrice('2.5')).toBe(2_500_000n);
    expect(parsePrice('0.0000011')).toBe(2n); // rounded up
    expect(parsePrice('0')).toBe(0n);
    for (const bad of ['', '-1', '1e3', 'abc', '1.', undefined]) expect(parsePrice(bad)).toBeNull();
  });
});

describe('relay view', () => {
  it('is ready when both sides say so, and when the keeper publishes nothing', () => {
    expect(relayView(status(), { keeperRole: true, gasPrice: 1_000_000n })).toMatchObject({ ready: true, reason: '', known: true });
    expect(relayView(null, none)).toMatchObject({ ready: true, reason: '', known: false });
    expect(relayView(null, { keeperRole: true, gasPrice: 99_000_000n })).toMatchObject({ ready: true });
  });

  it("trusts the keeper when it says it is not ready, whatever the web's checks say", () => {
    for (const reason of ['no_keeper_role', 'gas_price_high', 'low_balance', 'paused']) {
      expect(relayView(status({ ready: false, reason }), { keeperRole: true, gasPrice: 1_000_000n })).toMatchObject({ ready: false, reason });
    }
  });

  it('trusts the web when the realm says the keeper lacks the role', () => {
    expect(relayView(status(), { keeperRole: false, gasPrice: 1_000_000n })).toMatchObject({ ready: false, reason: 'no_keeper_role' });
    // Also for an older keeper that publishes no status.
    expect(relayView(null, { keeperRole: false, gasPrice: null })).toMatchObject({ ready: false, reason: 'no_keeper_role', known: false });
    // And when the keeper's own status says it has no role.
    expect(relayView(status({ keeperRole: false }), none)).toMatchObject({ ready: false, reason: 'no_keeper_role' });
  });

  it("trusts the web when the chain's gas price is above the keeper's limit", () => {
    const v = relayView(status(), { keeperRole: true, gasPrice: 3_000_001n });
    expect(v).toMatchObject({ ready: false, reason: 'gas_price_high', gasPrice: 3_000_001n, maxGasPrice: 3_000_000n });
    expect(relayView(status(), { keeperRole: true, gasPrice: 3_000_000n }).ready).toBe(true);
    // No cap: any price.
    expect(relayView(status({ maxGasPrice: '0' }), { keeperRole: true, gasPrice: 10n ** 12n }).ready).toBe(true);
  });

  it('names the most serious reason', () => {
    expect(relayView(status({ ready: false, reason: 'gas_price_high' }), { keeperRole: false, gasPrice: null }).reason).toBe('no_keeper_role');
    expect(relayView(status({ ready: false, reason: 'low_balance' }), { keeperRole: true, gasPrice: 9_000_000n }).reason).toBe('low_balance');
    // The keeper's own price shows when the web could not read one.
    expect(relayView(status({ ready: false, reason: 'gas_price_high', gasPrice: '4' }), none)).toMatchObject({ gasPrice: 4_000_000n });
  });
});
