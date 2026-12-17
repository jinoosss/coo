import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChainError, TxOutcomeUnknown } from './errors';
import { AdenaSigner, LegacySignatureUnsupported } from './signer';

// The fee is read from the chain before Adena is asked: a fixed one here.
vi.mock('./fee', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./fee')>()),
  chainFee: async () => ({ amount: 1000n, denom: 'ugnot' }),
}));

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

describe('AdenaSigner transactions', () => {
  const CALL = { pkgPath: 'gno.land/r/jinoosss/coo', func: 'Close', args: ['7'] };

  async function signerWith(doContract: () => Promise<unknown>) {
    (globalThis as { adena?: unknown }).adena = { ...fakeAdena([false, false, false]), DoContract: vi.fn(doContract) };
    return AdenaSigner.connect('dev', 'http://127.0.0.1:26657');
  }

  it('says when a transaction may have been broadcast without a known outcome', async () => {
    const thrown = await signerWith(async () => {
      throw new Error('extension closed');
    });
    await expect(thrown.callMany([CALL])).rejects.toBeInstanceOf(TxOutcomeUnknown);
    const failed = await signerWith(async () => ({ ...fail('NETWORK_TIMEOUT'), data: { hash: 'H' } }));
    await expect(failed.callMany([CALL])).rejects.toMatchObject({ name: 'TxOutcomeUnknown', txHash: 'H' });
    const noHash = await signerWith(async () => ok({}));
    await expect(noHash.callMany([CALL])).rejects.toBeInstanceOf(TxOutcomeUnknown);
  });

  it('keeps refusals and failed transactions apart from unknown outcomes', async () => {
    const declined = await signerWith(async () => fail('TRANSACTION_REJECTED'));
    await expect(declined.callMany([CALL])).rejects.not.toBeInstanceOf(TxOutcomeUnknown);
    const failed = await signerWith(async () => ({ ...fail('TRANSACTION_FAILED'), data: { hash: 'H', deliver_tx: { ResponseBase: { Error: { value: 'x' }, Log: 'coo: inactive' } } } }));
    await expect(failed.callMany([CALL])).rejects.toBeInstanceOf(ChainError);
    const landed = await signerWith(async () => ok({ hash: 'H', height: 9 }));
    await expect(landed.callMany([CALL])).resolves.toEqual({ hash: 'H', height: '9' });
  });
});

describe('AdenaSigner SignArbitrary', () => {
  const SIG = { pubKey: { typeUrl: '/tm.PubKeySecp256k1', value: 'A' }, signature: 'B' };

  it('asks for the sign-data format with the purpose, leaving the origin to Adena', async () => {
    const SignArbitrary = vi.fn(async (_p: unknown) => ok({ signed: {}, signature: SIG }));
    (globalThis as { adena?: unknown }).adena = { ...fakeAdena([false, false]), SignArbitrary };
    const signer = await AdenaSigner.connect('dev', 'http://127.0.0.1:26657');
    await expect(signer.signData({ data: 'hello', purpose: 'coo/sign-in', origin: 'https://coo.example' })).resolves.toEqual(SIG);
    expect(SignArbitrary).toHaveBeenCalledWith({ signer: ADDR, data: 'hello', purpose: 'coo/sign-in' });
  });

  it('says when Adena no longer signs the legacy document', async () => {
    const refusal = { ...fail('INVALID_FORMAT'), data: { error: 'purpose is required (e.g. "auth/SignIn"): SignArbitrary signs the gno sign-data format' } };
    (globalThis as { adena?: unknown }).adena = { ...fakeAdena([false, false]), SignArbitrary: vi.fn(async () => refusal) };
    const signer = await AdenaSigner.connect('dev', 'http://127.0.0.1:26657');
    await expect(signer.signArbitrary('hello')).rejects.toBeInstanceOf(LegacySignatureUnsupported);
  });

  it('keeps other refusals as they are', async () => {
    (globalThis as { adena?: unknown }).adena = { ...fakeAdena([false, false]), SignArbitrary: vi.fn(async () => fail('SIGN_REJECTED')) };
    const signer = await AdenaSigner.connect('dev', 'http://127.0.0.1:26657');
    await expect(signer.signArbitrary('hello')).rejects.not.toBeInstanceOf(LegacySignatureUnsupported);
  });
});
