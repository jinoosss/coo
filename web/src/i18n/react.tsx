import { Fragment, useSyncExternalStore, type ReactNode } from 'react';

import { getLang, LANGS, setLang, subscribe, t, type Lang, type MessageKey } from './core';

/**
 * Like t(), but placeholders may be React nodes:
 * tx('claim.sentTo', { addr: <code>g1…</code> }).
 */
export function tx(key: MessageKey, vars: Record<string, ReactNode>): ReactNode {
  const parts = t(key).split(/\{(\w+)\}/g);
  return parts.map((p, i) => <Fragment key={i}>{i % 2 ? (p in vars ? vars[p] : `{${p}}`) : p}</Fragment>);
}

/** Re-renders the component when the language changes. */
export function useI18n() {
  const lang = useSyncExternalStore(subscribe, getLang, getLang);
  return { lang, setLang, t, tx };
}

export function LanguageSelect() {
  const { lang, t } = useI18n();
  return (
    <label className="lang-select" title={t('lang.label')}>
      <span aria-hidden="true">🌐</span>
      <select value={lang} aria-label={t('lang.label')} onChange={(e) => setLang(e.target.value as Lang)}>
        {LANGS.map((l) => (
          <option key={l.code} value={l.code}>
            {l.label}
          </option>
        ))}
      </select>
    </label>
  );
}
