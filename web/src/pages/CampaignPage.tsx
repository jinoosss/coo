import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useAssetInfo } from '../assets';
import { CampaignHead } from '../components/CampaignHead';
import { ClaimsChart, type ClaimPoint } from '../components/ClaimsChart';
import { Pigeon } from '../components/Pigeon';
import { cross } from '../components/Sortie';
import { Amount, ClaimMeter, fmtTime, Notice, Spinner, Toasts, type Toast } from '../components/ui';
import { config } from '../config';
import { useAsync, useBlockBeat, useCampaignEvents } from '../hooks';
import { t as tr } from '../i18n/core';
import { useI18n } from '../i18n/react';
import { activeLinks, type Campaign } from '../lib/coo';
import type { CooEvent } from '../lib/keeper';
import { Link, navigate } from '../router';
import { coo } from '../services';
import { useWallet } from '../wallet/WalletContext';

const nowSec = () => Math.floor(Date.now() / 1000);

/**
 * A campaign as anyone sees it: what it gives, how far it got, its claims
 * over time. Nothing here manages it: links, settings and the setup steps
 * live on the creator's manage page (ManagePage), and recipients' addresses
 * are left out. The creator's wallet gets a way in.
 */
export function CampaignPage({ id }: { id: string }) {
  const wallet = useWallet();
  const { t } = useI18n();

  // Older create forms sent the creator here with ?generate=n: that is the manage page now.
  useEffect(() => {
    if (new URLSearchParams(location.search).has('generate')) navigate(`/campaigns/${id}/manage${location.search}`, { replace: true });
  }, [id]);

  const data = useAsync(async () => {
    const c = await coo.campaign(id);
    if (!c) return null;
    // Shared QR claims come from the event stream; other links carry their claim time.
    return { c, claimedAt: c.mode === 'shared' ? [] : (await coo.allLinks(id)).filter((l) => l.claimed).map((l) => l.claimedAt) };
  }, [id]);
  const c = data.data?.c;
  const info = useAssetInfo(c?.asset);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const reloadTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const onLive = useCallback(
    (e: CooEvent) => {
      clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(data.reload, 400);
      if (e.type !== 'Claimed') return;
      const toast = { id: Date.now() + Math.random(), text: tr('camp.justClaimed') };
      setToasts((prev) => [...prev.slice(-3), toast]);
      setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== toast.id)), 8000);
      cross();
    },
    // data.reload changes identity every render; the timer only needs the latest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const live = useCampaignEvents(id, onLive);
  const beat = useBlockBeat();

  const claims: ClaimPoint[] = useMemo(() => {
    if (c?.mode === 'shared') return live.events.filter((e) => e.type === 'Claimed').map((e) => ({ t: e.time }));
    return (data.data?.claimedAt ?? []).map((t) => ({ t }));
  }, [c?.mode, live.events, data.data]);

  if (data.loading && !data.data) return <Spinner label={t('camp.loading')} />;
  if (data.error) return <Notice kind="error">{data.error}</Notice>;
  if (!c) return <Notice kind="warn">{t('camp.missing', { id, chain: config.chainId })}</Notice>;

  const isCreator = wallet.address === c.creator;
  const open = c.status === 'active' || c.status === 'paused';
  // Funded, but the creator has not made the links yet.
  const preparing = open && activeLinks(c) === 0;
  const chartEnd = c.closed ? c.closedAt : Math.min(nowSec(), c.claimEnd);

  return (
    <section>
      <Toasts items={toasts} onDismiss={(tid) => setToasts((p) => p.filter((x) => x.id !== tid))} />
      <CampaignHead
        c={c}
        live={live.connected}
        beat={beat}
        actions={
          isCreator && (
            <Link href={`/campaigns/${id}/manage`} className="btn btn-primary btn-sm">
              {t('creator.manage')}
            </Link>
          )
        }
      />

      {preparing && (
        <div className="card preparing">
          <Pigeon size={72} mood="empty" />
          <div>
            <h2>{t('camp.preparingTitle')}</h2>
            <p className="muted">{t('camp.preparingBody')}</p>
          </div>
        </div>
      )}

      <div className="stats">
        <div className="stat">
          <span>{t('camp.stat.claimed')}</span>
          <strong>
            {c.claimed} / {c.maxClaims}
          </strong>
          <ClaimMeter claimed={c.claimed} max={c.maxClaims} />
        </div>
        <div className="stat">
          <span>{c.mode === 'sealed' ? t('camp.stat.pot') : t('camp.stat.perPerson')}</span>
          <strong>
            <Amount value={c.mode === 'sealed' ? c.pot : c.amountPerClaim} info={info} />
          </strong>
        </div>
        <div className="stat">
          <span>{c.closed ? t('camp.stat.refunded') : t('camp.stat.inPot')}</span>
          <strong>
            <Amount value={c.closed ? c.refundedGift : c.giftReserve} info={info} />
          </strong>
          <small className="muted">
            <ClaimedAmount c={c} info={info} />
          </small>
        </div>
        <TimeLeft c={c} />
      </div>

      {c.status === 'expired' && (
        <div className="card actions">
          <Notice kind="info">{t('camp.expiredPublic')}</Notice>
          {isCreator && (
            <Link href={`/campaigns/${id}/manage?tab=settings`} className="btn btn-primary">
              {t('creator.manage')}
            </Link>
          )}
        </div>
      )}

      <div className="section-head">
        <h2>{t('camp.chartTitle')}</h2>
      </div>
      <div className="card">
        <ClaimsChart claims={claims} start={c.createdAt} end={chartEnd} total={c.maxClaims} />
        {c.mode === 'shared' && <p className="muted small">{t('camp.sharedHistory')}</p>}
      </div>

      <p className="muted small">
        <Link href="/">{t('camp.back')}</Link>
      </p>
    </section>
  );
}

function ClaimedAmount({ c, info }: { c: Campaign; info: ReturnType<typeof useAssetInfo> }) {
  const { tx } = useI18n();
  return <>{tx('camp.stat.claimedAmount', { amount: <Amount value={c.claimedAmount} info={info} /> })}</>;
}

/** Days (or hours) left to claim; once over, when it ended. */
function TimeLeft({ c }: { c: Campaign }) {
  const { t } = useI18n();
  const end = c.closed ? Math.min(c.closedAt, c.claimEnd) : c.claimEnd;
  const left = end - nowSec();
  return (
    <div className="stat">
      <span>{t('camp.stat.timeLeft')}</span>
      <strong>
        {c.closed || left <= 0
          ? t('camp.stat.over')
          : left >= 86400
            ? t('camp.stat.daysLeft', { n: Math.floor(left / 86400) })
            : t('camp.stat.hoursLeft', { n: Math.max(1, Math.floor(left / 3600)) })}
      </strong>
      <small className="muted">{fmtTime(end)}</small>
    </div>
  );
}
