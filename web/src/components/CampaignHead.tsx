import type { ReactNode } from 'react';

import { useI18n } from '../i18n/react';
import { hasOption, type Campaign } from '../lib/coo';
import { fmtTime, ModeBadge, short, StatusBadge } from './ui';
import { displayMode } from '../lib/tiers';

/** Title, byline, live dot and status of a campaign (public and manage pages). */
export function CampaignHead({ c, live, beat, actions }: { c: Campaign; live: boolean; beat: number | null; actions?: ReactNode }) {
  const { t, tx } = useI18n();
  return (
    <div className="page-head">
      <div>
        <p className="eyebrow">
          {t('camp.eyebrow', { id: c.id })} · <ModeBadge mode={displayMode(c)} /> {hasOption(c, 'pin') && <span className="badge badge-mode">PIN</span>}
        </p>
        <h1>{c.title}</h1>
        <p className="muted small">
          {tx('camp.byline', { creator: <code>{short(c.creator, 6)}</code>, created: fmtTime(c.createdAt), ends: fmtTime(c.claimEnd) })}
        </p>
      </div>
      <div className="row gap-sm head-side">
        {live && (
          // Re-mounted on each new block, so the dot beats once per block.
          <span key={beat ?? 0} className={`live-dot ${beat ? 'beat' : ''}`} title={t('camp.liveTitle')}>
            {t('camp.live')}
          </span>
        )}
        <StatusBadge status={c.status} />
        {actions}
      </div>
    </div>
  );
}
