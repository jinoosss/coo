/**
 * Wallet signers that broadcast `/vm.m_call` txs: Adena (browser extension)
 * here, and a mnemonic signer (dev wallet, e2e script) in mnemonicSigner.ts.
 */
import type { ArbitrarySignature, ArbitrarySignDoc, SignDataRequest } from './arbitrary';
import { fromBase64, utf8Decode } from './bytes';
import { t } from '../i18n/core';
import { ChainError, TxOutcomeUnknown } from './errors';
import { chainFee, GasPriceTooHigh } from './fee';
import { pubKeyToAddress } from './keys';
import { RpcClient, type AbciResponseBase } from './rpc';

export interface ContractCall {
  pkgPath: string;
  func: string;
  args: string[];
  /** Coins sent with the call, e.g. "1000000ugnot". */
  send?: string;
}

export interface TxResult {
  hash: string;
  height: string;
  /** Raw deliver_tx data when the wallet returns it, e.g. `(5 uint64)`. */
  data?: string;
}

export interface CallOptions {
  gasWanted?: number;
}

export interface WalletSigner {
  readonly kind: 'adena' | 'dev';
  readonly label: string;
  getAddress(): Promise<string>;
  call(call: ContractCall, opts?: CallOptions): Promise<TxResult>;
  /** Several calls in one transaction (e.g. GRC20 Approve + CreateCampaign). */
  callMany(calls: ContractCall[], opts?: CallOptions): Promise<TxResult>;
  /**
   * Legacy Adena SignArbitrary signature (Adena up to 1.23; deterministic,
   * RFC 6979). Only campaigns with link keys v1 to v3 need it; a current
   * Adena refuses it (LegacySignatureUnsupported).
   */
  signArbitrary(data: string): Promise<ArbitrarySignature>;
  /**
   * Adena SignArbitrary signature in the gno sign-data format (Adena 1.24
   * and later; deterministic, RFC 6979). The wallet binds the page's own
   * origin: req.origin is the origin the caller expects it to be.
   */
  signData(req: SignDataRequest): Promise<ArbitrarySignature>;
  /** The signing account's secp256k1 public key when the wallet shares it (gas simulation of a first tx); null otherwise. */
  publicKey?(): Promise<Uint8Array | null>;
}

export const DEFAULT_GAS_WANTED = 50_000_000;

interface AdenaResponse<D> {
  code: number;
  status: 'success' | 'failure';
  type: string;
  message: string;
  data: D | null;
}

interface AdenaInjected {
  AddEstablish(name: string): Promise<AdenaResponse<unknown>>;
  GetAccount(): Promise<AdenaResponse<{ address: string; chainId: string; publicKey?: { value?: string } | null }>>;
  /** With purpose: the sign-data format (Adena 1.24+). Without: the legacy format, which Adena 1.24+ refuses (INVALID_FORMAT). */
  SignArbitrary(p: { signer: string; data: string; purpose?: string }): Promise<AdenaResponse<{ signed: ArbitrarySignDoc; signature: ArbitrarySignature }>>;
  SwitchNetwork?(chainId: string): Promise<AdenaResponse<unknown>>;
  /** Wallet events: the account or network picked in the extension changed. */
  On?(event: 'changedAccount' | 'changedNetwork', cb: (payload: unknown) => void): void;
  AddNetwork?(p: { chainId: string; chainName: string; rpcUrl: string }): Promise<AdenaResponse<unknown>>;
  DoContract(p: {
    messages: { type: '/vm.m_call'; value: { caller: string; send: string; pkg_path: string; func: string; args: string[] } }[];
    gasFee?: number;
    gasWanted?: number;
  }): Promise<AdenaResponse<DoContractData>>;
}

interface DoContractData {
  hash?: string;
  height?: string | number;
  check_tx?: { ResponseBase?: Partial<AbciResponseBase> };
  deliver_tx?: { ResponseBase?: Partial<AbciResponseBase> };
}

/**
 * The wallet cannot sign the legacy SignArbitrary document any more (Adena
 * 1.24 and later sign only the sign-data format), so the link keys of a
 * campaign made before it cannot be derived again with this wallet.
 */
export class LegacySignatureUnsupported extends Error {
  constructor() {
    super(t('error.legacyKeySignature'));
    this.name = 'LegacySignatureUnsupported';
  }
}

/** Whether Adena refused a SignArbitrary request for lacking a purpose: it signs only the sign-data format. */
function refusesLegacy(res: AdenaResponse<unknown>): boolean {
  if (res.status === 'success' || res.type !== 'INVALID_FORMAT') return false;
  let detail = res.message ?? '';
  try {
    detail += JSON.stringify(res.data ?? '');
  } catch {
    // unserializable data: the message alone decides
  }
  return /purpose/i.test(detail);
}

function adenaOk<D>(op: string, res: AdenaResponse<D>, allow: string[] = []): D {
  if (res.status === 'success' || allow.includes(res.type)) return (res.data ?? {}) as D;
  if (res.type.endsWith('_REJECTED')) throw new Error(t('error.rejected'));
  if (res.type === 'WALLET_LOCKED') throw new Error(t('error.walletLocked'));
  throw new Error(`Adena ${op} failed: ${res.type}${res.message ? ` (${res.message})` : ''}`);
}

export class AdenaSigner implements WalletSigner {
  readonly kind = 'adena' as const;
  readonly label = 'Adena';
  private readonly rpc: RpcClient;
  private constructor(
    private readonly adena: AdenaInjected,
    private readonly chainId: string,
    rpcUrl: string,
  ) {
    this.rpc = new RpcClient(rpcUrl);
  }

  static isInstalled(): boolean {
    return !!(globalThis as { adena?: unknown }).adena;
  }

  /**
   * Waits for the extension to inject window.adena: right after a reload the
   * page's scripts can run before the content script does.
   */
  static async waitForInjection(timeoutMs = 3000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!AdenaSigner.isInstalled()) {
      if (Date.now() >= deadline) return false;
      await new Promise((r) => setTimeout(r, 100));
    }
    return true;
  }

  /**
   * Reconnects after a reload without a popup: only when the site is still
   * established in Adena. "forget" means the user dropped the connection
   * (the site should stop trying); "later" means Adena could not answer now
   * (locked, not injected yet) and the choice should be kept.
   */
  static async restore(chainId: string, rpcUrl: string): Promise<AdenaSigner | 'forget' | 'later'> {
    if (!(await AdenaSigner.waitForInjection())) return 'later';
    const adena = (globalThis as { adena?: AdenaInjected }).adena!;
    const acc = await adena.GetAccount();
    if (acc.status !== 'success' || !acc.data?.address) {
      return acc.type === 'NOT_CONNECTED' || acc.type.endsWith('_REJECTED') ? 'forget' : 'later';
    }
    // Another network picked in Adena: the regular connect offers the switch.
    if (acc.data.chainId !== chainId) return AdenaSigner.connect(chainId, rpcUrl);
    return new AdenaSigner(adena, chainId, rpcUrl);
  }

  /**
   * The account Adena currently signs with: null when the site is no longer
   * connected, undefined when Adena cannot tell right now (e.g. locked).
   */
  async currentAccount(): Promise<{ address: string; chainId: string } | null | undefined> {
    const acc = await this.adena.GetAccount();
    if (acc.status === 'success' && acc.data?.address) return { address: acc.data.address, chainId: acc.data.chainId };
    return acc.type === 'NOT_CONNECTED' ? null : undefined;
  }

  /** Calls cb when Adena reports an account or network change. */
  onChange(cb: () => void): void {
    this.adena.On?.('changedAccount', cb);
    this.adena.On?.('changedNetwork', cb);
  }

  static async connect(chainId: string, rpcUrl: string): Promise<AdenaSigner> {
    const adena = (globalThis as { adena?: AdenaInjected }).adena;
    if (!adena) throw new Error(t('error.noAdena'));
    adenaOk('AddEstablish', await adena.AddEstablish('Coo'), ['ALREADY_CONNECTED']);
    const acc = adenaOk('GetAccount', await adena.GetAccount());
    if (acc.chainId !== chainId && adena.SwitchNetwork) {
      let sw = await adena.SwitchNetwork(chainId);
      if (sw.type === 'UNADDED_NETWORK' && adena.AddNetwork) {
        adenaOk('AddNetwork', await adena.AddNetwork({ chainId, chainName: `Coo ${chainId}`, rpcUrl }), ['NETWORK_ALREADY_EXISTS']);
        sw = await adena.SwitchNetwork(chainId);
      }
      adenaOk('SwitchNetwork', sw, ['REDUNDANT_CHANGE_REQUEST']);
    }
    return new AdenaSigner(adena, chainId, rpcUrl);
  }

  async getAddress(): Promise<string> {
    return (await this.unlockedAccount()).address;
  }

  /** The account's public key if Adena reports one (it does once the account has a key on chain); only one that matches the address. */
  async publicKey(): Promise<Uint8Array | null> {
    try {
      const acc = await this.adena.GetAccount();
      const value = acc.status === 'success' ? acc.data?.publicKey?.value : undefined;
      if (!value || !acc.data) return null;
      const pk = fromBase64(value);
      return pk.length === 33 && pubKeyToAddress(pk) === acc.data.address ? pk : null;
    } catch {
      return null;
    }
  }

  /**
   * The current account, unlocking Adena first when it is locked: a
   * connection request makes Adena show its unlock screen (GetAccount alone
   * only answers WALLET_LOCKED), then the account is read again.
   */
  private async unlockedAccount(): Promise<{ address: string; chainId: string }> {
    let acc = await this.adena.GetAccount();
    if (acc.type === 'WALLET_LOCKED') {
      adenaOk('AddEstablish', await this.adena.AddEstablish('Coo'), ['ALREADY_CONNECTED']);
      acc = await this.adena.GetAccount();
    }
    return adenaOk('GetAccount', acc);
  }

  /** The signing account, checked right before each signature: the user can
   * switch Adena to another network after connecting, where the same realm
   * path may hold another (possibly hostile) contract. */
  private async signerOnChain(): Promise<string> {
    const acc = await this.unlockedAccount();
    if (acc.chainId !== this.chainId) throw new Error(t('error.wrongChain', { want: this.chainId, got: acc.chainId || '?' }));
    return acc.address;
  }

  /** ugnot fee at the chain's gas price (fee.ts); refuses to guess when it cannot be read. */
  private async fee(gasWanted: number): Promise<number> {
    let f;
    try {
      f = await chainFee(this.rpc, BigInt(gasWanted));
    } catch (e) {
      if (e instanceof GasPriceTooHigh) throw e;
      throw new ChainError(t('error.gasPrice'), { cause: e });
    }
    if (f.denom !== 'ugnot' || f.amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new ChainError(t('error.gasPrice'));
    return Number(f.amount);
  }

  call(call: ContractCall, opts: CallOptions = {}): Promise<TxResult> {
    return this.callMany([call], opts);
  }

  async signArbitrary(data: string): Promise<ArbitrarySignature> {
    const signer = await this.signerOnChain();
    const answer = await this.adena.SignArbitrary({ signer, data });
    if (refusesLegacy(answer)) throw new LegacySignatureUnsupported();
    const res = adenaOk('SignArbitrary', answer);
    if (!res.signature) throw new Error('Adena returned no signature');
    return res.signature;
  }

  async signData(req: SignDataRequest): Promise<ArbitrarySignature> {
    const signer = await this.signerOnChain();
    // The origin is not sent: Adena takes it from the browser.
    const res = adenaOk('SignArbitrary', await this.adena.SignArbitrary({ signer, data: req.data, purpose: req.purpose }));
    if (!res.signature) throw new Error('Adena returned no signature');
    return res.signature;
  }

  async callMany(calls: ContractCall[], opts: CallOptions = {}): Promise<TxResult> {
    const caller = await this.signerOnChain();
    const gasWanted = opts.gasWanted ?? DEFAULT_GAS_WANTED;
    const gasFee = await this.fee(gasWanted);
    // From here on Adena may broadcast: an answer that does not say how the
    // transaction ended is a TxOutcomeUnknown, never a plain failure.
    let res: AdenaResponse<DoContractData>;
    try {
      res = await this.adena.DoContract({
        messages: calls.map((call) => ({
          type: '/vm.m_call' as const,
          value: { caller, send: call.send ?? '', pkg_path: call.pkgPath, func: call.func, args: call.args },
        })),
        gasWanted,
        gasFee,
      });
    } catch (e) {
      throw new TxOutcomeUnknown(`Adena DoContract failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
    const d = res.data ?? {};
    const failed = d.check_tx?.ResponseBase?.Error ? d.check_tx.ResponseBase : d.deliver_tx?.ResponseBase?.Error ? d.deliver_tx.ResponseBase : null;
    if (failed) {
      const v = typeof failed.Error?.value === 'string' ? failed.Error.value : '';
      throw new ChainError(`Transaction failed: ${res.message || res.type}`, { log: `${v}\n${failed.Log ?? ''}`, ...(d.hash ? { txHash: d.hash } : {}) });
    }
    // Declined or locked: nothing was sent. Any other failure may have been broadcast.
    if (res.status !== 'success' && (res.type.endsWith('_REJECTED') || res.type === 'WALLET_LOCKED')) adenaOk('DoContract', res);
    if (res.status !== 'success') throw new TxOutcomeUnknown(`Adena DoContract failed: ${res.type}${res.message ? ` (${res.message})` : ''}`, d.hash ? { txHash: d.hash } : {});
    if (!d.hash) throw new TxOutcomeUnknown('Adena returned no transaction hash');
    const raw = d.deliver_tx?.ResponseBase?.Data;
    let data: string | undefined;
    try {
      data = raw ? utf8Decode(fromBase64(raw)) : undefined;
    } catch {
      data = undefined;
    }
    return { hash: d.hash, height: d.height !== undefined ? String(d.height) : '', ...(data ? { data } : {}) };
  }
}
