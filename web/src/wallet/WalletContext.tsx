import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { config } from '../config';
import { clearCreatorSession, storedSession } from '../lib/creatorSession';
import { clearMasters } from '../lib/masterKey';
import { localStore } from '../lib/storage';
import { AdenaSigner, type WalletSigner } from '../lib/signer';
import { loadDevAccounts, type DevAccount } from './devAccounts';

/** The dev wallet's signer, loaded only when a dev wallet connects (it brings the BIP39 wordlist; not bundled without VITE_DEV_WALLET). */
async function devSigner(a: DevAccount): Promise<WalletSigner> {
  if (import.meta.env.VITE_DEV_WALLET !== 'true' || !config.devWallet) throw new Error('dev wallets are disabled');
  const { MnemonicSigner } = await import('../lib/mnemonicSigner');
  return MnemonicSigner.fromMnemonic(a.name, a.mnemonic, config.chainId, config.rpcUrl);
}

/** Remembers which wallet to reconnect after a reload ("adena" or "dev:<name>"). */
const LAST_WALLET = 'coo:wallet';

/** How often the Adena account is re-read while the page is visible (backs up Adena's own events). */
const ACCOUNT_POLL_MS = 3000;

interface Wallet {
  signer: WalletSigner | null;
  address: string | null;
  /** The network the wallet signs on (Adena can be switched away from this site's). */
  chainId: string | null;
  connecting: boolean;
  connectAdena(): Promise<void>;
  connectDev(a: DevAccount): Promise<void>;
  disconnect(): void;
}

const Ctx = createContext<Wallet | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [signer, setSigner] = useState<WalletSigner | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [chainId, setChainId] = useState<string | null>(null);
  // Starts true when a wallet is to be restored, so pages do not flash "connect your wallet".
  const [connecting, setConnecting] = useState(() => !!localStore.getItem(LAST_WALLET));
  // The live signer: Adena event callbacks cannot be removed, so stale ones check it.
  const current = useRef<WalletSigner | null>(null);
  const shown = useRef<string | null>(null);

  const use = useCallback((s: WalletSigner | null, addr: string | null) => {
    current.current = s;
    shown.current = addr;
    setSigner(s);
    setAddress(addr);
    // Dev wallets sign for this site's chain; Adena reports its own below.
    setChainId(s && !(s instanceof AdenaSigner) ? config.chainId : null);
  }, []);

  const attach = useCallback(
    async (make: () => Promise<WalletSigner>, remember: string) => {
      setConnecting(true);
      try {
        const s = await make();
        use(s, await s.getAddress());
        localStore.setItem(LAST_WALLET, remember);
      } finally {
        setConnecting(false);
      }
    },
    [use],
  );

  const disconnect = useCallback(() => {
    clearMasters();
    localStore.removeItem(LAST_WALLET);
    use(null, null);
  }, [use]);

  // Reconnect the last wallet after a reload.
  useEffect(() => {
    const last = localStore.getItem(LAST_WALLET);
    if (last === 'adena') {
      void AdenaSigner.restore(config.chainId, config.rpcUrl)
        .then(async (r) => {
          if (r === 'forget') localStore.removeItem(LAST_WALLET);
          else if (r !== 'later') use(r, await r.getAddress());
        })
        .catch(() => {})
        .finally(() => setConnecting(false));
    } else if (last?.startsWith('dev:')) {
      void loadDevAccounts()
        .then((accounts) => {
          const a = accounts.find((x) => `dev:${x.name}` === last);
          if (a) return attach(() => devSigner(a), last);
          localStore.removeItem(LAST_WALLET);
        })
        .catch(() => {})
        .finally(() => setConnecting(false));
    } else {
      setConnecting(false);
    }
  }, [attach, use]);

  // Follow the account picked in Adena: its events, plus a poll and a check on
  // focus for Adena versions whose events do not reach the page.
  useEffect(() => {
    if (!(signer instanceof AdenaSigner)) return;
    const s = signer;
    let live = true;
    const sync = async () => {
      let acc: { address: string; chainId: string } | null | undefined;
      try {
        acc = await s.currentAccount();
      } catch {
        return;
      }
      if (!live || current.current !== s || acc === undefined) return;
      if (acc === null) {
        disconnect();
        return;
      }
      const addr = acc.address;
      setChainId(acc.chainId || null);
      if (addr !== shown.current) {
        // Link master keys belong to the previous account.
        clearMasters();
        shown.current = addr;
        setAddress(addr);
      }
    };
    void sync();
    s.onChange(() => void sync());
    const onVisible = () => document.visibilityState === 'visible' && void sync();
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(() => document.visibilityState === 'visible' && void sync(), ACCOUNT_POLL_MS);
    return () => {
      live = false;
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
    };
  }, [signer, disconnect]);

  // A creator session belongs to one connection of one account: switching
  // accounts or disconnecting ends it, and so does coming back (after a
  // reload) on another account. A reload restoring the same account keeps it.
  const lastAddress = useRef<string | null>(null);
  useEffect(() => {
    const s = storedSession();
    if ((lastAddress.current && lastAddress.current !== address) || (address && s && s.address !== address)) clearCreatorSession();
    lastAddress.current = address;
  }, [address]);

  const value = useMemo<Wallet>(
    () => ({
      signer,
      address,
      chainId,
      connecting,
      connectAdena: () => attach(() => AdenaSigner.connect(config.chainId, config.rpcUrl), 'adena'),
      connectDev: (a) => attach(() => devSigner(a), `dev:${a.name}`),
      disconnect,
    }),
    [signer, address, chainId, connecting, attach, disconnect],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet(): Wallet {
  const w = useContext(Ctx);
  if (!w) throw new Error('useWallet outside WalletProvider');
  return w;
}
