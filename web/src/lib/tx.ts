/**
 * tm2 `std.Tx` with gno `vm.m_call` messages: sign payload (amino JSON) and
 * binary encoding (amino/proto3) for broadcast_tx_commit.
 */
import { encodeCharacterSet, sortedJsonStringify } from './json';
import { SECP256K1_PUBKEY_TYPE_URL } from './keys';
import { utf8Encode } from './bytes';
import { ProtoWriter } from './proto';

export const MSG_CALL_TYPE_URL = '/vm.m_call';

/** Amino field names of gno.land/pkg/sdk/vm.MsgCall. */
export interface MsgCallValue {
  caller: string;
  send: string;
  max_deposit: string;
  pkg_path: string;
  func: string;
  args: string[];
}

export interface TxFee {
  gasWanted: bigint;
  /** e.g. "1000000ugnot" */
  gasFee: string;
}

export interface UnsignedTx {
  msgs: MsgCallValue[];
  fee: TxFee;
  memo: string;
}

function msgCallAminoJson(m: MsgCallValue): Record<string, unknown> {
  const out: Record<string, unknown> = {
    '@type': MSG_CALL_TYPE_URL,
    caller: m.caller,
    send: m.send,
    max_deposit: m.max_deposit,
    pkg_path: m.pkg_path,
    func: m.func,
  };
  if (m.args.length > 0) out.args = m.args;
  return out;
}

/** Canonical sign bytes (legacy fee rendering, accepted by every tm2 node). */
export function txSignBytes(tx: UnsignedTx, chainId: string, accountNumber: string, sequence: string): Uint8Array {
  const payload = {
    chain_id: chainId,
    account_number: accountNumber,
    sequence,
    fee: { gas_fee: tx.fee.gasFee, gas_wanted: tx.fee.gasWanted.toString(10) },
    msgs: tx.msgs.map(msgCallAminoJson),
    memo: tx.memo,
  };
  return utf8Encode(encodeCharacterSet(sortedJsonStringify(payload)));
}

function encodeAny(typeUrl: string, value: Uint8Array): Uint8Array {
  return new ProtoWriter().string(1, typeUrl).bytes(2, value).finish();
}

function encodeMsgCall(m: MsgCallValue): Uint8Array {
  return new ProtoWriter()
    .string(1, m.caller)
    .string(2, m.send)
    .string(3, m.max_deposit)
    .string(4, m.pkg_path)
    .string(5, m.func)
    .repeatedString(6, m.args)
    .finish();
}

/**
 * Binary-encodes a tx with a single secp256k1 signature. A simulation
 * (`.app/simulate`) takes it unsigned: no signature, and no public key when
 * the account already has one on chain.
 */
export function encodeTx(tx: UnsignedTx, pubKey: Uint8Array | null, signature: Uint8Array): Uint8Array {
  const w = new ProtoWriter();
  for (const m of tx.msgs) w.message(1, encodeAny(MSG_CALL_TYPE_URL, encodeMsgCall(m)));
  w.message(2, new ProtoWriter().sint64(1, tx.fee.gasWanted).string(2, tx.fee.gasFee).finish());
  const pk = pubKey ? encodeAny(SECP256K1_PUBKEY_TYPE_URL, new ProtoWriter().bytes(1, pubKey).finish()) : undefined;
  w.message(3, new ProtoWriter().message(1, pk).bytes(2, signature).finish());
  w.string(4, tx.memo);
  return w.finish();
}
