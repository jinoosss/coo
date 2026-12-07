import { afterEach, describe, expect, it, vi } from 'vitest';

import { AdenaSigner } from './signer';

const ADDR = 'g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq';
const ok = <D>(data: D) => ({ code: 0, status: 'success' as const, type: 'OK', message: '', data });
const fail = (type: string) => ({ code: 1, status: 'failure' as const, type, message: '', data: null });

function fakeAdena(locked: boolean[]) {
  const states = [...locked];
  return {
    AddEstablish: vi.fn(async () => fail('ALREADY_CONNECTED')),
    GetAccount: vi.fn(async () => (states.shift() ? fail('WALLET_LOCKED') : ok({ address: ADDR, chainId: 'dev' }))),
  };
}

afterEach(() => {
  delete (globalThis as { adena?: unknown }).adena;
});

describe('AdenaSigner when Adena is locked', () => {
  it('asks Adena to unlock (a connection request) and reads the account again', async () => {
    const adena = fakeAdena([false, true, false]);
    (globalThis as { adena?: unknown }).adena = adena;
    const signer = await AdenaSigner.connect('dev', 'http://127.0.0.1:26657');
    expect(adena.AddEstablish).toHaveBeenCalledTimes(1);
    await expect(signer.getAddress()).resolves.toBe(ADDR);
    expect(adena.AddEstablish).toHaveBeenCalledTimes(2);
  });

  it('says so in words when it stays locked', async () => {
    const adena = fakeAdena([false, true, true]);
    (globalThis as { adena?: unknown }).adena = adena;
    const signer = await AdenaSigner.connect('dev', 'http://127.0.0.1:26657');
    await expect(signer.getAddress()).rejects.toThrow(/locked/i);
  });
});
