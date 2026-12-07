/** Minimal tm2 JSON-RPC client over fetch (gnoland RPC allows CORS). */
import { fromBase64, toBase64, utf8Decode, utf8Encode } from './bytes';
import { t } from '../i18n/core';
import { ChainError } from './errors';
import { parseQevalResult } from './qeval';

interface JsonRpcResponse<T> {
  result?: T;
  error?: { code: number; message: string; data?: string };
}

export interface AbciResponseBase {
  Error: { '@type': string; value?: unknown } | null;
  Data: string | null;
  Log: string;
}

export interface BroadcastTxCommitResult {
  check_tx: { ResponseBase: AbciResponseBase };
  deliver_tx: { ResponseBase: AbciResponseBase };
  hash: string;
  height: string;
}

export interface AccountInfo {
  coins: string;
  accountNumber: string;
  sequence: string;
}

/** Human-readable message for an ABCI error. */
export function abciErrorMessage(base: Pick<AbciResponseBase, 'Error' | 'Log'>): string {
  const err = base.Error;
  if (err && typeof err.value === 'string' && err.value) return err.value;
  const log = base.Log ?? '';
  const trace = /Msg Traces:\s*\n\s*\d+\s+\S+ - ([^\n]+)/.exec(log);
  if (trace?.[1]) return trace[1];
  const first = log.split('\n').find((l) => l.trim() && !l.startsWith('--='));
  return first?.trim() || (err ? err['@type'] : 'unknown error');
}

export class RpcClient {
  readonly url: string;
  private nextId = 1;

  constructor(url: string) {
    this.url = url.replace(/\/+$/, '');
  }

  async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: this.nextId++, method, params }),
      });
    } catch (e) {
      throw new ChainError(t('error.rpcDown', { url: this.url }), { cause: e });
    }
    const text = await res.text();
    let body: JsonRpcResponse<T>;
    try {
      body = JSON.parse(text) as JsonRpcResponse<T>;
    } catch {
      throw new ChainError(`rpc ${method}: HTTP ${res.status}: invalid JSON`, { log: text });
    }
    if (body.error) {
      throw new ChainError(`rpc ${method}: ${body.error.message}${body.error.data ? `: ${body.error.data}` : ''}`, {
        log: body.error.data ?? '',
      });
    }
    if (body.result === undefined) throw new ChainError(`rpc ${method}: empty result`);
    return body.result;
  }

  /** data: the answer of most queries; value: of `.app/…` ones (e.g. `.app/simulate`). */
  async abciQuery(path: string, data?: Uint8Array): Promise<{ data: Uint8Array | null; value: Uint8Array | null; error: AbciResponseBase['Error']; log: string }> {
    const r = await this.call<{ response: { ResponseBase: AbciResponseBase; Value?: string | null } }>('abci_query', {
      path,
      data: data ? toBase64(data) : '',
    });
    const base = r.response.ResponseBase;
    return {
      data: base.Data ? fromBase64(base.Data) : null,
      value: r.response.Value ? fromBase64(r.response.Value) : null,
      error: base.Error,
      log: base.Log ?? '',
    };
  }

  /** Evaluates `expr` in `pkgPath` and returns the first result, decoded. */
  async qeval(pkgPath: string, expr: string): Promise<string> {
    const q = await this.abciQuery('vm/qeval', utf8Encode(`${pkgPath}.${expr}`));
    if (q.error) {
      throw new ChainError(`qeval ${expr}: ${abciErrorMessage({ Error: q.error, Log: q.log })}`, { log: q.log });
    }
    const values = parseQevalResult(q.data ? utf8Decode(q.data) : '');
    if (!values[0]) throw new ChainError(`qeval ${expr}: empty result`);
    return values[0].value;
  }

  /** Returns null for accounts unknown to the chain (never funded). */
  async getAccount(address: string): Promise<AccountInfo | null> {
    const q = await this.abciQuery(`auth/accounts/${address}`);
    if (q.error) throw new ChainError(`query account: ${abciErrorMessage({ Error: q.error, Log: q.log })}`);
    const text = q.data ? utf8Decode(q.data).trim() : '';
    if (!text || text === 'null') return null;
    const ba = (JSON.parse(text) as { BaseAccount?: { coins: string; account_number: string; sequence: string } })
      .BaseAccount;
    if (!ba) return null;
    return { coins: ba.coins ?? '', accountNumber: String(ba.account_number ?? '0'), sequence: String(ba.sequence ?? '0') };
  }

  /** Height of the newest block the node has. */
  async latestHeight(): Promise<number> {
    const r = await this.call<{ sync_info?: { latest_block_height?: string } }>('status');
    return Number(r.sync_info?.latest_block_height ?? 0);
  }

  /** ugnot balance of an address (0 for unknown accounts). */
  async balance(address: string): Promise<bigint> {
    const q = await this.abciQuery(`bank/balances/${address}`);
    const text = q.data ? utf8Decode(q.data).trim() : '';
    const m = /"?(\d+)ugnot/.exec(text);
    return m?.[1] ? BigInt(m[1]) : 0n;
  }

  async broadcastTxCommit(tx: Uint8Array): Promise<BroadcastTxCommitResult> {
    return this.call<BroadcastTxCommitResult>('broadcast_tx_commit', { tx: toBase64(tx) });
  }
}
