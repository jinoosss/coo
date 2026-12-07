/**
 * Gas estimates from the chain: `.app/simulate` runs a transaction against
 * the latest state without committing it, and reports the gas it used.
 *
 * The node does not verify signatures when simulating realm calls, so the
 * tx goes unsigned. It still needs the caller's public key: the one stored
 * on chain (any account that has sent a tx) or one passed in. An account
 * that never sent a tx and whose key is unknown cannot be simulated; the
 * callers then fall back to fixed limits.
 *
 * The fee is charged on gasWanted in full, so a tight estimate saves the
 * signer money; the margin covers what changes between the simulation and
 * the block (e.g. a tree node split by another tx) and the signature bytes
 * the unsigned tx lacks.
 */
import { utf8Decode } from './bytes';
import type { RpcClient } from './rpc';
import type { ContractCall } from './signer';
import { encodeTx, type MsgCallValue } from './tx';

export type SimResult =
  | { ok: true; gasUsed: number; data: string }
  /**
   * The tx failed: in a message (failedMsg is its index: the realm refused
   * or panicked) or around them (failedMsg null: auth, unknown key, gas).
   */
  | { ok: false; gasUsed: number; error: string; type: string; log: string; failedMsg: number | null };

/** Simulates calls under gasWanted; null when the node cannot be asked. */
export type Simulator = (calls: ContractCall[], gasWanted: number) => Promise<SimResult | null>;

/** Fallback when the chain's block gas limit cannot be read (dev chains: 3,000,000,000). */
export const DEFAULT_TX_GAS_CAP = 1_500_000_000;

/** Margin over simulated usage: +25% and 2M. */
export function withMargin(gasUsed: number): number {
  return Math.ceil(gasUsed * 1.25) + 2_000_000;
}

/** The calls as m_call messages from caller. */
export function msgCalls(caller: string, calls: ContractCall[]): MsgCallValue[] {
  return calls.map((c) => ({ caller, send: c.send ?? '', max_deposit: '', pkg_path: c.pkgPath, func: c.func, args: c.args }));
}

/**
 * The unsigned tx a simulation runs. Its fee is 1ugnot whatever the gas: the
 * node skips the minimum gas price when simulating, so the caller only needs
 * that much balance (a zero fee does not encode to a valid coin).
 */
export function simulationTx(caller: string, calls: ContractCall[], gasWanted: number, pubKey: Uint8Array | null = null): Uint8Array {
  return encodeTx({ msgs: msgCalls(caller, calls), fee: { gasWanted: BigInt(gasWanted), gasFee: '1ugnot' }, memo: '' }, pubKey, new Uint8Array());
}

/**
 * Simulates calls from caller under a gasWanted limit. Throws only when the
 * node cannot be asked (transport, query error); a failing tx is a result.
 */
export async function simulate(rpc: RpcClient, caller: string, calls: ContractCall[], gasWanted: number, pubKey: Uint8Array | null = null): Promise<SimResult> {
  const q = await rpc.abciQuery('.app/simulate', simulationTx(caller, calls, gasWanted, pubKey));
  if (q.error) throw new Error(`simulate: ${q.error['@type']}`);
  if (!q.value) throw new Error('simulate: empty answer');
  return decodeSimResult(q.value);
}

/**
 * Half the chain's block gas limit (consensus_params MaxGas): what one of
 * this app's transactions may ask for, leaving room for others in the
 * block. DEFAULT_TX_GAS_CAP when the limit cannot be read or is unbounded.
 */
export async function txGasCap(rpc: RpcClient): Promise<number> {
  try {
    const r = await rpc.call<{ consensus_params?: { Block?: { MaxGas?: string | number } } }>('consensus_params');
    const max = Number(r.consensus_params?.Block?.MaxGas ?? 0);
    return Number.isSafeInteger(max) && max > 0 ? Math.floor(max / 2) : DEFAULT_TX_GAS_CAP;
  } catch {
    return DEFAULT_TX_GAS_CAP;
  }
}

/* ---- amino binary of sdk.Result {ResponseBase{Error, Data, Events, Log, Info}, GasWanted, GasUsed} ---- */

class Reader {
  pos = 0;
  constructor(readonly b: Uint8Array) {}
  get done(): boolean {
    return this.pos >= this.b.length;
  }
  varint(): bigint {
    let v = 0n;
    let shift = 0n;
    for (;;) {
      if (this.pos >= this.b.length) throw new Error('truncated varint');
      const byte = this.b[this.pos++]!;
      v |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) return v;
      shift += 7n;
      if (shift > 63n) throw new Error('varint too long');
    }
  }
  bytes(): Uint8Array {
    const n = Number(this.varint());
    if (this.pos + n > this.b.length) throw new Error('truncated field');
    const out = this.b.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  skip(wire: number): void {
    if (wire === 0) this.varint();
    else if (wire === 2) this.bytes();
    else if (wire === 1) this.pos += 8;
    else if (wire === 5) this.pos += 4;
    else throw new Error(`unsupported wire type ${wire}`);
  }
  /** Calls fn(field, wire) for each field; fn returns false to skip it. */
  fields(fn: (field: number, wire: number) => boolean): void {
    while (!this.done) {
      const tag = Number(this.varint());
      const field = tag >> 3;
      const wire = tag & 7;
      if (!fn(field, wire)) this.skip(wire);
    }
  }
}

/** amino int64: zigzag varint. */
function zigzag(v: bigint): number {
  return Number(v & 1n ? -((v + 1n) >> 1n) : v >> 1n);
}

export function decodeSimResult(bytes: Uint8Array): SimResult {
  let errType = '';
  let hasError = false;
  let data = '';
  let log = '';
  let gasUsed = 0;
  const r = new Reader(bytes);
  r.fields((field, wire) => {
    if (field === 1 && wire === 2) {
      const base = new Reader(r.bytes());
      base.fields((f, w) => {
        if (f === 1 && w === 2) {
          hasError = true;
          const any = new Reader(base.bytes());
          any.fields((af, aw) => {
            if (af === 1 && aw === 2) {
              errType = utf8Decode(any.bytes());
              return true;
            }
            return false;
          });
          return true;
        }
        if (f === 2 && w === 2) {
          data = utf8Decode(base.bytes());
          return true;
        }
        if (f === 4 && w === 2) {
          log = utf8Decode(base.bytes());
          return true;
        }
        return false;
      });
      return true;
    }
    if (field === 3 && wire === 0) {
      gasUsed = zigzag(r.varint());
      return true;
    }
    return false;
  });
  if (!hasError) return { ok: true, gasUsed, data };
  const failed = /^msg:(\d+),success:false/m.exec(log);
  return { ok: false, gasUsed, error: simErrorMessage(errType, log), type: errType, log, failedMsg: failed ? Number(failed[1]) : null };
}

/** The first line that says what went wrong (a VM panic, Msg Traces), else the error type. */
function simErrorMessage(type: string, log: string): string {
  const panic = /VM panic: [^\n]+/.exec(log);
  if (panic) return panic[0];
  const trace = /Msg Traces:\s*\n\s*\d+\s+\S+ - ([^\n]+)/.exec(log);
  if (trace?.[1]) return trace[1];
  const first = log.split('\n').find((l) => l.trim() && !l.startsWith('--='));
  return first?.trim() || type || 'simulation failed';
}
