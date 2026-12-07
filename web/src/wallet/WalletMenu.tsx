import { useEffect, useRef, useState } from 'react';

import { useI18n } from '../i18n/react';
import { describeError } from '../lib/errors';
import { AdenaSigner } from '../lib/signer';
import { Gnot, short } from '../components/ui';
import { config } from '../config';
import { useAsync } from '../hooks';
import { rpc } from '../services';
import { loadDevAccounts, type DevAccount } from './devAccounts';
import { adenaAppStoreUrl, isMobileDevice } from '../lib/adenaMobile';
import { ADENA_STORE_URL } from './AdenaInstall';
import { Link } from '../router';
import { useCreatorSession } from './useCreatorSession';
import { useWallet } from './WalletContext';

export function WalletMenu({ compact = false }: { compact?: boolean }) {
  const w = useWallet();
  const session = useCreatorSession();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [devs, setDevs] = useState<DevAccount[]>([]);
  const [err, setErr] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  // Read when the menu opens (and again after a change of account).
  const balance = useAsync(async () => (open && w.address ? rpc.balance(w.address) : null), [open, w.address]);

  useEffect(() => {
    void loadDevAccounts().then(setDevs);
  }, []);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setErr('');
    try {
      await fn();
      setOpen(false);
    } catch (e) {
      setErr(describeError(e));
    }
  };

  if (w.address && w.signer) {
    const wrongNet = !!w.chainId && w.chainId !== config.chainId;
    return (
      <div className="wallet" ref={ref}>
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(!open)}>
          <span className={`dot ${wrongNet ? 'dot-warn' : ''}`} /> {w.signer.label} · {short(w.address, 4)}
        </button>
        {open && (
          <div className="menu">
            <div className="menu-addr">{w.address}</div>
            <div className="menu-meta">
              <span>
                {t('wallet.network')} <code>{w.chainId ?? '…'}</code>
              </span>
              <span>
                {t('wallet.balance')} {balance.data != null ? <Gnot ugnot={balance.data} /> : '…'}
              </span>
            </div>
            {wrongNet && <div className="menu-error">{t('status.network.long', { got: w.chainId!, want: config.chainId })}</div>}
            {session.active && <div className="menu-note">✓ {t('creator.bar')}</div>}
            <Link
              href="/#mine"
              className="menu-item"
              onClick={(e) => {
                setOpen(false);
                // Already home: no route change, just scroll to the section.
                if (location.pathname === '/') {
                  e.preventDefault();
                  document.getElementById('mine')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
              }}
            >
              {t('creator.myCampaigns')}
            </Link>
            {session.active && (
              <button type="button" className="menu-item" onClick={() => (session.signOut(), setOpen(false))}>
                {t('creator.signOut')}
              </button>
            )}
            <button type="button" className="menu-item" onClick={() => void navigator.clipboard.writeText(w.address!)}>
              {t('wallet.copyAddress')}
            </button>
            <button type="button" className="menu-item" onClick={() => (w.disconnect(), setOpen(false))}>
              {t('wallet.disconnect')}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="wallet" ref={ref}>
      <button type="button" className={compact ? 'btn btn-ghost' : 'btn btn-primary'} disabled={w.connecting} onClick={() => setOpen(!open)}>
        {w.connecting ? t('wallet.connecting') : t('wallet.connect')}
      </button>
      {open && (
        <div className="menu">
          {AdenaSigner.isInstalled() ? (
            <button type="button" className="menu-item" onClick={() => void run(w.connectAdena)}>
              Adena
            </button>
          ) : (
            // No extension: connecting can only fail, so offer the install instead.
            <>
              <a className="menu-item" href={isMobileDevice() ? adenaAppStoreUrl() : ADENA_STORE_URL} target="_blank" rel="noreferrer">
                {t('wallet.installAdena')} <small>{t('wallet.notInstalled')}</small>
              </a>
              {/* The Adena app has no message signing, which link keys need. */}
              {isMobileDevice() && <div className="menu-note">{t('wallet.mobileCreator')}</div>}
            </>
          )}
          {devs.length > 0 && <div className="menu-label">{t('wallet.devWallets')}</div>}
          {devs.map((d) => (
            <button key={d.name} type="button" className="menu-item" onClick={() => void run(() => w.connectDev(d))}>
              {d.name} <small>{short(d.address, 4)}</small>
            </button>
          ))}
          {err && <div className="menu-error">{err}</div>}
        </div>
      )}
    </div>
  );
}
