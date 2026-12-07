import { useEffect, useState } from 'react';

import { Copy } from '../components/ui';
import { useI18n } from '../i18n/react';
import { adenaAppStoreUrl, isMobileDevice } from '../lib/adenaMobile';
import { AdenaSigner } from '../lib/signer';

/** Adena's Chrome Web Store page (the official site links to the same listing). */
export const ADENA_STORE_URL = 'https://chromewebstore.google.com/detail/adena/oefglhbffgfkcpboeackfgdagmlnihnh';

/**
 * Whether Adena is installed: null while the page waits for the extension to
 * inject itself (it can come after the app's first render).
 */
export function useAdenaInstalled(): boolean | null {
  const [installed, setInstalled] = useState<boolean | null>(() => (AdenaSigner.isInstalled() ? true : null));
  useEffect(() => {
    if (installed) return;
    let live = true;
    void AdenaSigner.waitForInjection(1500).then((ok) => live && setInstalled(ok));
    return () => {
      live = false;
    };
  }, [installed]);
  return installed;
}

/**
 * Walks someone without a wallet through getting Adena. On a computer: the
 * Chrome extension, then back to this tab (a reload keeps the claim secret,
 * which lives in sessionStorage). On a phone: the Adena app, which shares its
 * address over a deep link (onMobileConnect); the link for a computer stays
 * one tap away.
 */
export function AdenaInstall({ linkForPc, onMobileConnect, mobileAddress }: { linkForPc?: string; onMobileConnect?: () => void; mobileAddress?: string }) {
  const { t } = useI18n();
  if (isMobileDevice() && mobileAddress && onMobileConnect) {
    // The address is in already: switching accounts is all that is left to offer.
    return (
      <div className="row gap-sm">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onMobileConnect}>
          {t('adena.mobileAgain')}
        </button>
      </div>
    );
  }
  if (isMobileDevice()) {
    return (
      <div className="adena-install">
        <strong>{t('adena.mobileTitle')}</strong>
        <p className="small">{t('adena.mobileBody')}</p>
        <div className="row gap-sm">
          {onMobileConnect && (
            <button type="button" className="btn btn-primary btn-sm" onClick={onMobileConnect}>
              {t('adena.mobileConnect')}
            </button>
          )}
          <a className="btn btn-ghost btn-sm" href={adenaAppStoreUrl()} target="_blank" rel="noreferrer">
            {t('adena.mobileInstall')}
          </a>
          {linkForPc && <Copy text={linkForPc} label={t('adena.copyForPc')} />}
        </div>
      </div>
    );
  }
  return (
    <div className="adena-install">
      <strong>{t('adena.title')}</strong>
      <ol className="adena-steps small">
        <li>{t('adena.step1')}</li>
        <li>{t('adena.step2')}</li>
        <li>{t('adena.step3')}</li>
      </ol>
      <div className="row gap-sm">
        <a className="btn btn-primary btn-sm" href={ADENA_STORE_URL} target="_blank" rel="noreferrer">
          {t('adena.install')}
        </a>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => location.reload()}>
          {t('adena.installed')}
        </button>
      </div>
      <p className="muted small">{t('adena.keep')}</p>
    </div>
  );
}
