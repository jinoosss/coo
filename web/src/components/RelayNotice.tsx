import { useEffect, useState } from 'react';

import { useI18n } from '../i18n/react';
import { formatUnits } from '../lib/amount';
import { relayReasonText } from '../lib/errors';
import { PRICE_DECIMALS } from '../lib/maxGasPrice';
import type { RelayView } from '../lib/relay';
import { Notice } from './ui';

/**
 * Where the keeper's relay status is shown: a claim page that can fall back
 * to the recipient's own wallet, a shared QR claim page (only the keeper can
 * deliver it), the create form of a shared QR (the keeper will guard it).
 */
export type RelayContext = 'claim' | 'claimShared' | 'create';

/**
 * Why the keeper is not relaying claims, in plain words, and what to do
 * instead. A polite live region: a status that changes (paused, or back)
 * is read out by screen readers. It stays mounted so the change is heard.
 */
export function RelayNotice({ view, context }: { view: RelayView | null; context: RelayContext }) {
  const { t } = useI18n();
  // Says "available again" only after it was shown as paused on this page.
  const [wasDown, setWasDown] = useState(false);
  const down = !!view && !view.ready;
  useEffect(() => {
    if (down) setWasDown(true);
  }, [down]);

  let body = null;
  if (view && down && view.reason) {
    const gas =
      view.reason === 'gas_price_high' && view.gasPrice !== null && view.maxGasPrice !== null
        ? ` ${t('relay.gasDetail', { price: formatUnits(view.gasPrice, PRICE_DECIMALS), max: formatUnits(view.maxGasPrice, PRICE_DECIMALS) })}`
        : '';
    const why = relayReasonText(view.reason) + gas;
    body = (
      <Notice kind="warn">
        {context === 'create' ? (
          view.reason === 'no_keeper_role' ? (
            t('create.p.sharedNoRole')
          ) : (
            t('create.relayWarn', { why })
          )
        ) : (
          <>
            <strong>{t('relay.title')}</strong> {why} {context === 'claimShared' ? t('relay.sharedWait') : t('relay.selfClaim')}
          </>
        )}
      </Notice>
    );
  } else if (view?.ready && wasDown) {
    body = <Notice kind="ok">{context === 'create' ? t('relay.backCreate') : t('relay.back')}</Notice>;
  }
  return (
    <div className="relay-status" role="status" aria-live="polite" aria-atomic="true">
      {body}
    </div>
  );
}
