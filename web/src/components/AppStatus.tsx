import { useCallback, useEffect, useRef, useState } from 'react';

import { config } from '../config';
import { useI18n } from '../i18n/react';
import { keeper, rpc } from '../services';
import { useWallet } from '../wallet/WalletContext';
import type { PigeonMood } from './Pigeon';

/** How the app is doing, worst first: the chain, the wallet's network, the keeper. */
export type AppHealth = 'rpc' | 'network' | 'keeper' | 'ok';

const RPC_EVERY_MS = 20_000;
const KEEPER_EVERY_MS = 60_000;

/** The header pigeon for each state. */
export const HEALTH_MOOD: Record<AppHealth, PigeonMood> = { rpc: 'confused', network: 'sign', keeper: 'sleepy', ok: 'normal' };

/**
 * Polls the RPC node and the keeper while the tab is visible, and reads the
 * wallet's network. recheck() runs both checks now (the "try again" button).
 */
export function useAppHealth(): { health: AppHealth; walletChain: string | null; recheck: () => void } {
  const wallet = useWallet();
  const [rpcOk, setRpcOk] = useState(true);
  const [keeperOk, setKeeperOk] = useState(true);
  const live = useRef(true);

  const checkRpc = useCallback(async () => {
    const ok = await rpc.latestHeight().then(
      (h) => h > 0,
      () => false,
    );
    if (live.current) setRpcOk(ok);
  }, []);
  const checkKeeper = useCallback(async () => {
    const ok = await keeper.info().then(
      (i) => i.chainId === config.chainId,
      () => false,
    );
    if (live.current) setKeeperOk(ok);
  }, []);

  useEffect(() => {
    live.current = true;
    void checkRpc();
    void checkKeeper();
    const visible = () => document.visibilityState === 'visible';
    const a = setInterval(() => visible() && void checkRpc(), RPC_EVERY_MS);
    const b = setInterval(() => visible() && void checkKeeper(), KEEPER_EVERY_MS);
    return () => {
      live.current = false;
      clearInterval(a);
      clearInterval(b);
    };
  }, [checkRpc, checkKeeper]);

  const wrongNetwork = !!wallet.chainId && wallet.chainId !== config.chainId;
  const health: AppHealth = !rpcOk ? 'rpc' : wrongNetwork ? 'network' : !keeperOk ? 'keeper' : 'ok';
  return {
    health,
    walletChain: wallet.chainId,
    recheck: () => {
      void checkRpc();
      void checkKeeper();
    },
  };
}

/**
 * The state in words next to the header pigeon (only when something is off);
 * a tap opens a speech bubble with the details.
 */
export function AppStatusChip({ health, walletChain, recheck }: ReturnType<typeof useAppHealth>) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  useEffect(() => {
    if (health === 'ok') setOpen(false);
  }, [health]);
  if (health === 'ok') return null;
  return (
    <div className="app-status" ref={ref}>
      <button type="button" className={`status-chip status-${health}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        {t(`status.${health}.short`)}
      </button>
      {open && (
        <div className="bubble" role="status">
          <p>{t(`status.${health}.long`, { got: walletChain ?? '?', want: config.chainId })}</p>
          {health === 'rpc' && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={recheck}>
              {t('status.retry')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
