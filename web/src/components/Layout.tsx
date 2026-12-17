import type { ReactNode } from 'react';

import { config } from '../config';
import type { Lang } from '../i18n/core';
import { LanguageSelect, useI18n } from '../i18n/react';
import { Link, usePath } from '../router';
import { WalletMenu } from '../wallet/WalletMenu';
import { setSoundOn, useSoundOn } from '../lib/feedback';
import { setTheme, useTheme } from '../lib/theme';
import { AppStatusChip, HEALTH_MOOD, useAppHealth } from './AppStatus';
import { Flock, setFlockEnabled, useFlockEnabled } from './Flock';
import { Pigeon } from './Pigeon';
import { SortieLayer } from './Sortie';

/** The source repository. */
export const REPO_URL = 'https://github.com/jinoosss/coo';

/** The service overview, in Korean for Korean and in English for the other languages (the docs have no others). */
export function docsUrl(lang: Lang): string {
  return `${REPO_URL}/blob/main/docs/overview${lang === 'ko' ? '.ko' : ''}.md`;
}

export function Layout({ children, bare = false }: { children: ReactNode; bare?: boolean }) {
  const { lang, t } = useI18n();
  const flock = useFlockEnabled();
  const sound = useSoundOn();
  const health = useAppHealth();
  const theme = useTheme();
  const path = usePath();
  const here = (href: string) => (path === href ? 'page' : undefined);
  return (
    <div className={bare ? 'shell shell-bare' : 'shell'}>
      <header className="topbar">
        <div className="brand-wrap">
          <Link href="/" className="brand">
            <Pigeon size={34} mood={HEALTH_MOOD[health.health]} />
            <span>Coo</span>
          </Link>
          <AppStatusChip {...health} />
        </div>
        {!bare && (
          <nav>
            <Link href="/campaigns" className="nav-link" aria-current={here('/campaigns')}>
              {t('nav.campaigns')}
            </Link>
            <Link href="/new" className="nav-link" aria-current={here('/new')}>
              {t('nav.new')}
            </Link>
          </nav>
        )}
        <div className="row gap-sm">
          <button
            type="button"
            className="btn btn-ghost theme-toggle"
            aria-label={theme === 'dark' ? t('theme.toLight') : t('theme.toDark')}
            title={theme === 'dark' ? t('theme.toLight') : t('theme.toDark')}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          >
            <span aria-hidden="true">{theme === 'dark' ? '☀️' : '🌙'}</span>
          </button>
          <LanguageSelect />
          <WalletMenu compact />
        </div>
      </header>
      <Flock />
      <SortieLayer />
      <main>{children}</main>
      <footer className="footer">
        {t('footer.tagline')} · {t('footer.chain')} <code>{config.chainId}</code> · {t('footer.realm')} <code>{config.realm}</code>
        <div className="footer-links">
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            GitHub
          </a>
          {' · '}
          <a href={docsUrl(lang)} target="_blank" rel="noreferrer">
            {t('footer.docs')}
          </a>
        </div>
        <div>
          <button type="button" className="btn btn-ghost btn-sm flock-toggle" aria-pressed={flock} onClick={() => setFlockEnabled(!flock)}>
            🐦 {flock ? t('flock.on') : t('flock.off')}
          </button>{' '}
          <button type="button" className="btn btn-ghost btn-sm flock-toggle" aria-pressed={sound} onClick={() => setSoundOn(!sound)}>
            {sound ? `🔊 ${t('sound.on')}` : `🔈 ${t('sound.off')}`}
          </button>
        </div>
      </footer>
    </div>
  );
}
