/**
 * Signs locally with a BIP39 mnemonic: the dev wallet (local chain only) and
 * the e2e script. Kept out of signer.ts so the browser bundle loads it, and
 * the BIP39 wordlist, only when a dev wallet is used.
 */
import { HDKey } from '@scure/bip32';
import { mnemonicToSeed, validateMnemonic } from '@scure/bip39';
import { wordlist as english } from '@scure/bip39/wordlists/english.js';

import { arbitrarySignBytes, makeArbitrarySignDoc, makeSignDataDoc, type ArbitrarySignature, type SignDataRequest } from './arbitrary';
import { fromBase64, toBase64, utf8Decode } from './bytes';
import { t } from '../i18n/core';
import { ChainError, TxOutcomeUnknown } from './errors';
import { chainFee, GasPriceTooHigh } from './fee';
import { pubKeyToAddress, signBytes } from './keys';
import { abciErrorMessage, RpcClient, type AbciResponseBase } from './rpc';
import { DEFAULT_GAS_WANTED, type CallOptions, type ContractCall, type TxResult, type WalletSigner } from './signer';
import { encodeTx, txSignBytes, type UnsignedTx } from './tx';

function checkCommit(res: { hash: string; height: string; check_tx: { ResponseBase: AbciResponseBase }; deliver_tx: { ResponseBase: AbciResponseBase } }): TxResult {
  for (const [stage, base] of [
    ['check_tx', res.check_tx?.ResponseBase],
    ['deliver_tx', res.deliver_tx?.ResponseBase],
  ] as const) {
    if (base?.Error) {
      const v = typeof base.Error.value === 'string' ? base.Error.value : '';
      throw new ChainError(`Transaction failed (${stage}): ${abciErrorMessage(base)}`, {
        log: `${v}\n${base.Log ?? ''}`,
        txHash: res.hash,
      });
    }
  }
  const raw = res.deliver_tx?.ResponseBase?.Data;
  return { hash: res.hash, height: String(res.height), ...(raw ? { data: utf8Decode(fromBase64(raw)) } : {}) };
}

/** Signs locally with a BIP39 mnemonic (m/44'/118'/0'/0/0). DEV ONLY in the browser. */
export class MnemonicSigner implements WalletSigner {
  readonly kind = 'dev' as const;
  readonly label: string;
  readonly address: string;
  readonly rpc: RpcClient;
  readonly #chainId: string;
  readonly #priv: Uint8Array;
  readonly #pub: Uint8Array;
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(label: string, priv: Uint8Array, pub: Uint8Array, chainId: string, rpcUrl: string) {
    this.label = label;
    this.#priv = priv;
    this.#pub = pub;
    this.#chainId = chainId;
    this.address = pubKeyToAddress(pub);
    this.rpc = new RpcClient(rpcUrl);
  }

  static async fromMnemonic(label: string, mnemonic: string, chainId: string, rpcUrl: string): Promise<MnemonicSigner> {
    const normalized = mnemonic.trim().split(/\s+/).join(' ');
    if (!validateMnemonic(normalized, english)) throw new Error('invalid mnemonic');
    const key = HDKey.fromMasterSeed(await mnemonicToSeed(normalized)).derive("m/44'/118'/0'/0/0");
    if (!key.privateKey || !key.publicKey) throw new Error('key derivation failed');
    return new MnemonicSigner(label, key.privateKey, key.publicKey, chainId, rpcUrl);
  }

  async getAddress(): Promise<string> {
    return this.address;
  }

  async publicKey(): Promise<Uint8Array | null> {
    return this.#pub;
  }

  call(call: ContractCall, opts: CallOptions = {}): Promise<TxResult> {
    return this.callMany([call], opts);
  }

  async signArbitrary(data: string): Promise<ArbitrarySignature> {
    return this.#signDoc(makeArbitrarySignDoc(this.#chainId, this.address, data));
  }

  /** Signs for req.origin as given: the dev wallet trusts the page, which Adena does not. */
  async signData(req: SignDataRequest): Promise<ArbitrarySignature> {
    return this.#signDoc(makeSignDataDoc(this.#chainId, this.address, req));
  }

  #signDoc(doc: Parameters<typeof arbitrarySignBytes>[0]): ArbitrarySignature {
    return {
      pubKey: { typeUrl: '/tm.PubKeySecp256k1', value: toBase64(this.#pub) },
      signature: toBase64(signBytes(arbitrarySignBytes(doc), this.#priv)),
    };
  }

  callMany(calls: ContractCall[], opts: CallOptions = {}): Promise<TxResult> {
    const run = async (): Promise<TxResult> => {
      const acc = await this.rpc.getAccount(this.address);
      if (!acc) throw new ChainError(t('error.noFunds', { addr: this.address }));
      const gasWanted = BigInt(opts.gasWanted ?? DEFAULT_GAS_WANTED);
      const tx: UnsignedTx = {
        msgs: calls.map((call) => ({
          caller: this.address,
          send: call.send ?? '',
          max_deposit: '',
          pkg_path: call.pkgPath,
          func: call.func,
          args: call.args,
        })),
        fee: { gasWanted, gasFee: await this.#fee(gasWanted) },
        memo: '',
      };
      const sig = signBytes(txSignBytes(tx, this.#chainId, acc.accountNumber, acc.sequence), this.#priv);
      let res;
      try {
        res = await this.rpc.broadcastTxCommit(encodeTx(tx, this.#pub, sig));
      } catch (e) {
        // The node may have taken the transaction before the answer was lost.
        throw new TxOutcomeUnknown(`broadcast failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
      }
      return checkCommit(res);
    };
    const p = this.#queue.then(run, run);
    this.#queue = p.catch(() => undefined);
    return p;
  }

  /** The chain fee (fee.ts), falling back to 1 GNOT: dev chains and tests only. */
  async #fee(gasWanted: bigint): Promise<string> {
    try {
      const f = await chainFee(this.rpc, gasWanted);
      return `${f.amount}${f.denom}`;
    } catch (e) {
      if (e instanceof GasPriceTooHigh) throw e;
      return '1000000ugnot';
    }
  }
}
