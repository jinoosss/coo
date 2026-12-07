import { useState, type ReactNode } from 'react';

import { useI18n } from '../i18n/react';
import { describeError } from '../lib/errors';
import { Link } from '../router';
import { useCreatorSession } from '../wallet/useCreatorSession';
import { useWallet } from '../wallet/WalletContext';
import { WalletMenu } from '../wallet/WalletMenu';
import { Pigeon } from './Pigeon';
import { Notice, short, Spinner } from './ui';

/**
 * "Confirm it's you": the wallet signs the creator sign-in message (no fee,
 * nothing sent) and the creator pages open for 24 hours.
 */
export function SignInCard({ title, body }: { title: string; body?: string }) {
  const { t } = useI18n();
  const wallet = useWallet();
  const session = useCreatorSession();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const signIn = async () => {
    setErr('');
    setBusy(true);
    try {
      await session.signIn();
    } catch (e) {
      setErr(describeError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card gate">
      <Pigeon size={88} mood="sealed" />
      <div>
        <h2>{title}</h2>
        {wallet.address && <p className="mono small muted">{short(wallet.address, 8)}</p>}
        <p className="muted">{body ?? t('creator.signBody')}</p>
        {err && <Notice kind="error">{err}</Notice>}
        <div className="row gap-sm">
          <button type="button" className="btn btn-primary" disabled={busy || !wallet.signer} onClick={() => void signIn()}>
            {busy ? t('creator.signing') : t('creator.signButton')}
          </button>
        </div>
        <p className="muted small">{t('creator.otherAccount')}</p>
      </div>
    </div>
  );
}

/**
 * The manage pages of a campaign: open to its creator's wallet once a
 * creator session is open. Anyone else gets the way in (connect, switch
 * account, sign) and a way back to the public page.
 */
export function CreatorGate({ creator, campaignId, children }: { creator: string; campaignId: string; children: ReactNode }) {
  const { t, tx } = useI18n();
  const wallet = useWallet();
  const session = useCreatorSession();
  const publicLink = (
    <Link href={`/campaigns/${campaignId}`} className="btn btn-ghost">
      {t('creator.publicView')}
    </Link>
  );

  if (wallet.connecting) return <Spinner label={t('wallet.connecting')} />;
  if (!wallet.address) {
    return (
      <div className="card gate">
        <Pigeon size={88} mood="sign" />
        <div>
          <h2>{t('creator.connectTitle')}</h2>
          <p className="muted">{tx('creator.connectBody', { id: campaignId, addr: <code>{short(creator, 6)}</code> })}</p>
          <div className="row gap-sm">
            <WalletMenu />
            {publicLink}
          </div>
        </div>
      </div>
    );
  }
  if (wallet.address !== creator) {
    return (
      <div className="card gate">
        <Pigeon size={88} mood="stop" />
        <div>
          <h2>{t('creator.notOwnerTitle')}</h2>
          <p className="muted">{tx('creator.notOwnerBody', { addr: <code>{short(creator, 6)}</code> })}</p>
          <div className="row gap-sm">{publicLink}</div>
        </div>
      </div>
    );
  }
  if (!session.active) return <SignInCard title={t('creator.confirmTitle')} />;
  return <>{children}</>;
}

/** The strip on top of the manage pages: whose they are, the public page, sign out. */
export function AdminBar({ campaignId }: { campaignId?: string }) {
  const { t } = useI18n();
  const wallet = useWallet();
  const session = useCreatorSession();
  return (
    <div className="admin-bar">
      <span>
        <b>{t('creator.bar')}</b> · <code>{short(wallet.address ?? '', 6)}</code>
      </span>
      <span className="row gap-sm">
        {campaignId && (
          <Link href={`/campaigns/${campaignId}`} className="btn btn-ghost btn-sm">
            {t('creator.publicView')}
          </Link>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={session.signOut}>
          {t('creator.signOut')}
        </button>
      </span>
    </div>
  );
}
