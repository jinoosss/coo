import { useMemo, useState } from 'react';

import { useAssetInfo } from '../assets';
import { CreatorGate } from '../components/CreatorGate';
import { Qr, Spinner, Notice, TokenSource } from '../components/ui';
import { config } from '../config';
import { useAsync } from '../hooks';
import { useI18n } from '../i18n/react';
import { formatUnits } from '../lib/amount';
import { hasOption, linkUrl, type Campaign } from '../lib/coo';
import { LinkStore } from '../lib/linkStore';
import { openSeal } from '../lib/seal';
import { linkOrigin } from '../lib/siteOrigin';
import { coo } from '../services';
import { isTiers } from '../lib/tiers';

/**
 * Printable QR cards for the unclaimed links stored in this browser (or one
 * poster for a shared QR). A creator page: behind the same gate as manage.
 */
export function PrintPage({ id }: { id: string }) {
  const { t } = useI18n();
  const campaign = useAsync(() => coo.campaign(id), [id]);
  if (campaign.loading && !campaign.data) return <Spinner label={t('print.preparing')} />;
  if (campaign.error || !campaign.data) return <Notice kind="error">{campaign.error || t('print.notFound')}</Notice>;
  return (
    <CreatorGate creator={campaign.data.creator} campaignId={id}>
      <PrintView id={id} c={campaign.data} />
    </CreatorGate>
  );
}

function PrintView({ id, c }: { id: string; c: Campaign }) {
  const { t } = useI18n();
  const store = useMemo(() => new LinkStore(config.chainId, config.realm), []);
  const [withPin, setWithPin] = useState(false);
  const data = useAsync(async () => {
    const chain = new Map((await coo.allLinks(id)).map((l) => [l.pubKey, l]));
    return store
      .load(id)
      .map((l) => ({ l, ch: chain.get(l.pubKey) }))
      .filter(({ ch }) => ch && !ch.claimed && !ch.revoked);
  }, [id]);
  const info = useAssetInfo(c.asset);

  if (data.loading) return <Spinner label={t('print.preparing')} />;
  if (data.error || !data.data) return <Notice kind="error">{data.error || t('print.notFound')}</Notice>;
  const cards = data.data;
  if (c.status === 'closed' || c.status === 'expired') {
    return <Notice kind="warn">{t('print.over', { id, status: t(`status.${c.status}`) })}</Notice>;
  }
  // Amounts are printed with the token's decimals, never a guess.
  if (!info) return <Notice kind="warn">{t('token.unknown')}</Notice>;
  const pinCampaign = hasOption(c, 'pin');
  const origin = linkOrigin(config.siteOrigin, location.origin).origin;

  if (c.mode === 'shared') {
    const card = cards[0];
    if (!card) return <Notice kind="warn">{t('print.noQr')}</Notice>;
    return (
      <div className="print">
        <div className="print-bar no-print">
          <span>{t('print.poster', { title: c.title })}</span>
          <button className="btn btn-primary" onClick={() => window.print()}>
            {t('print.print')}
          </button>
        </div>
        <div className="poster">
          <div className="print-amount">
            {formatUnits(c.amountPerClaim, info.decimals)} {info.symbol}
          </div>
          <TokenSource info={info} />
          <div className="print-title">{c.title}</div>
          <Qr text={linkUrl(origin, id, card.l.seed)} size={360} />
          <div className="print-hint">{t('print.posterHint', { n: c.maxClaims })}</div>
          {pinCampaign && withPin && card.l.pin && <div className="print-pin">PIN {card.l.pin}</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="print">
      <div className="print-bar no-print">
        <span>{t('print.cards', { n: cards.length, title: c.title })}</span>
        {pinCampaign && (
          <label className="check">
            <input type="checkbox" checked={withPin} onChange={(e) => setWithPin(e.target.checked)} /> {t('print.withPins')}
          </label>
        )}
        <button className="btn btn-primary" onClick={() => window.print()}>
          {t('print.print')}
        </button>
      </div>
      {withPin && (
        <div className="no-print">
          <Notice kind="warn">{t('print.pinWarn')}</Notice>
        </div>
      )}
      <div className="print-grid">
        {cards.map(({ l, ch }, i) => {
          // Gifts by amount: the amount sealed on chain for this link (opened with its secret), not this browser's note of it.
          const tierAmount = isTiers(c) && ch ? (openSeal(id, ch.pubKey, l.seed, ch.sealed)?.amount ?? null) : null;
          return (
            <div className="print-card" key={l.pubKey}>
              <Qr text={linkUrl(origin, id, l.seed)} size={150} />
              <div>
                {/* Gifts by amount: each card says its own amount. */}
                <div className="print-amount">
                  {tierAmount !== null ? `${formatUnits(tierAmount, info.decimals)} ${info.symbol}` : c.mode === 'sealed' ? t('print.lucky') : `${formatUnits(ch!.amount, info.decimals)} ${info.symbol}`}
                </div>
                {(c.mode !== 'sealed' || tierAmount !== null) && <TokenSource info={info} />}
                <div className="print-title">{c.title}</div>
                <div className="print-hint">{t('print.cardHint')}</div>
                {pinCampaign && withPin && l.pin && <div className="print-pin">PIN {l.pin}</div>}
                <div className="print-no">
                  Coo #{c.id}-{l.index !== undefined ? l.index + 1 : i + 1}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
