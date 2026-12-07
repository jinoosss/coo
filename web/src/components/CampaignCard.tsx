import { useAssetInfo } from '../assets';
import type { Campaign } from '../lib/coo';
import { useI18n } from '../i18n/react';
import { Link } from '../router';
import { Pigeon } from './Pigeon';
import { Amount, ClaimMeter, ModeBadge, short, StatusBadge } from './ui';
import { displayMode } from '../lib/tiers';

/** Open campaigns whose claim window ends within a day get the pigeon with the clock. */
export const SOON_S = 24 * 3600;

export const isOpen = (c: Campaign) => c.status === 'active' || c.status === 'paused';

/** A campaign in a list: opens its public page, or its manage page for the creator's own list. */
export function CampaignCard({ c, showCreator, manage = false }: { c: Campaign; showCreator: boolean; manage?: boolean }) {
  const { t, tx } = useI18n();
  const soon = isOpen(c) && c.claimEnd - Date.now() / 1000 < SOON_S && c.claimEnd > Date.now() / 1000;
  return (
    <Link href={`/campaigns/${c.id}${manage ? '/manage' : ''}`} className={`card campaign-card ${soon ? 'ending-soon' : ''}`}>
      <div className="row between">
        <span className="muted small">#{c.id}</span>
        <span className="row gap-sm">
          {soon && (
            <span className="soon-badge">
              <Pigeon size={26} mood="clock" />
              {t('home.endingSoon')}
            </span>
          )}
          <StatusBadge status={c.status} />
        </span>
      </div>
      <h3>{c.title}</h3>
      <p className="small">
        <CampaignAmount c={c} /> <ModeBadge mode={displayMode(c)} />
      </p>
      <ClaimMeter claimed={c.claimed} max={c.maxClaims} />
      <p className="muted small">
        {t('home.cardStats', { claimed: c.claimed, links: c.linkCount })}
        {showCreator && tx('home.byCreator', { creator: <code>{short(c.creator, 6)}</code> })}
      </p>
    </Link>
  );
}

function CampaignAmount({ c }: { c: Campaign }) {
  const info = useAssetInfo(c.asset);
  const { tx } = useI18n();
  return c.mode === 'sealed' ? (
    <>{tx('home.potLinks', { pot: <Amount value={c.pot} info={info} />, count: c.maxClaims })}</>
  ) : (
    <>
      <Amount value={c.amountPerClaim} info={info} /> × {c.maxClaims}
    </>
  );
}

/** Placeholder cards while a list loads. */
export function CardSkeletons({ n = 3 }: { n?: number }) {
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="card campaign-card skeleton" aria-hidden="true" />
      ))}
    </>
  );
}
