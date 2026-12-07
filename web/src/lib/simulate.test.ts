import { describe, expect, it } from 'vitest';

import { utf8Encode } from './bytes';
import { ProtoWriter } from './proto';
import { decodeSimResult, simulationTx, txGasCap, withMargin, DEFAULT_TX_GAS_CAP } from './simulate';
import type { RpcClient } from './rpc';

/** amino sdk.Result: ResponseBase{Error(Any), Data, Log}, GasWanted, GasUsed. */
function result(opts: { errType?: string; data?: string; log?: string; gasUsed: bigint }): Uint8Array {
  const base = new ProtoWriter();
  if (opts.errType) base.message(1, new ProtoWriter().string(1, opts.errType).finish());
  base.bytes(2, opts.data ? utf8Encode(opts.data) : undefined).string(4, opts.log);
  return new ProtoWriter().message(1, base.finish()).sint64(2, 3_000_000_000n).sint64(3, opts.gasUsed).finish();
}

describe('simulation', () => {
  it('reads the gas used and the results of a passing tx', () => {
    expect(decodeSimResult(result({ data: '(30000000 int64)\n\n(true bool)\n\n', gasUsed: 21_515_464n }))).toEqual({
      ok: true,
      gasUsed: 21_515_464,
      data: '(30000000 int64)\n\n(true bool)\n\n',
    });
  });

  it('names the message a failing tx failed in', () => {
    const log = 'msg:0,success:true,log:,events:[]\nmsg:1,success:true,log:,events:[]\nmsg:2,success:false,log:--= Error =--\nVM panic: coo: inactive: campaign storage is already purged\n';
    const r = decodeSimResult(result({ errType: '/abci.StringError', log, gasUsed: 22_265_273n }));
    expect(r).toMatchObject({ ok: false, failedMsg: 2, gasUsed: 22_265_273, error: 'VM panic: coo: inactive: campaign storage is already purged' });
  });

  it('tells a failure around the messages (no key, out of gas) from one in them', () => {
    const r = decodeSimResult(result({ errType: '/std.InvalidPubKeyError', log: '--= Error =--\nData: x\nMsg Traces:\n    0  /tm2/pkg/std/errors.go:106 - PubKey not found\n', gasUsed: 0n }));
    expect(r).toMatchObject({ ok: false, failedMsg: null, type: '/std.InvalidPubKeyError', error: 'PubKey not found' });
  });

  it('builds an unsigned tx without a public key unless given one', () => {
    const call = { pkgPath: 'gno.land/r/jinoosss/coo', func: 'Close', args: ['2'] };
    const bare = simulationTx('g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5', [call], 100_000_000);
    const withKey = simulationTx('g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5', [call], 100_000_000, new Uint8Array(33).fill(2));
    expect(withKey.length - bare.length).toBeGreaterThan(33);
    // 1ugnot fee: a zero coin encodes to nothing, which the node refuses.
    expect(new TextDecoder().decode(bare)).toContain('1ugnot');
  });

  it('adds a margin', () => {
    expect(withMargin(20_000_000)).toBe(27_000_000);
  });

  it('caps a transaction at half the block gas limit', async () => {
    const rpc = (maxGas: unknown) => ({ call: async () => ({ consensus_params: { Block: { MaxGas: maxGas } } }) }) as unknown as RpcClient;
    expect(await txGasCap(rpc('3000000000'))).toBe(1_500_000_000);
    expect(await txGasCap(rpc('-1'))).toBe(DEFAULT_TX_GAS_CAP);
    expect(await txGasCap({ call: async () => Promise.reject(new Error('down')) } as unknown as RpcClient)).toBe(DEFAULT_TX_GAS_CAP);
  });
});
