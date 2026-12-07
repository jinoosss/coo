import { useEffect, useState, type ReactNode } from 'react';
import QRCode from 'qrcode';

import { locale } from '../i18n/core';
import { useI18n } from '../i18n/react';
import { formatUnits, tokenRealm, type AssetInfo } from '../lib/amount';
import type { CampaignStatus } from '../lib/coo';
import { formatGnot } from '../lib/coo';
import type { DisplayMode } from '../lib/tiers';
import { Pigeon } from './Pigeon';
import { fly } from './Sortie';

export function Gnot({ ugnot, unit = true }: { ugnot: bigint; unit?: boolean }) {
  return (
    <span className="amount">
      {formatGnot(ugnot)}
      {unit && <small> GNOT</small>}
    </span>
  );
}

/** An amount of any asset (GNOT or a GRC20 token); "…" while the token's decimals are not known (never a guess). */
export function Amount({ value, info, unit = true }: { value: bigint; info: AssetInfo | null; unit?: boolean }) {
  if (!info) return <span className="amount muted">…</span>;
  return (
    <span className="amount">
      {formatUnits(value, info.decimals)}
      {unit && <small> {info.symbol}</small>}
    </span>
  );
}

/**
 * The realm of a GRC20 gift, next to its amount: any realm can name its
 * token "GNOT" or copy a known symbol, the path tells them apart.
 */
export function TokenSource({ info }: { info: AssetInfo | null }) {
  const { t } = useI18n();
  if (!info || info.native) return null;
  let path: string;
  try {
    path = tokenRealm(info.asset);
  } catch {
    path = info.asset;
  }
  return (
    <small className="muted token-source">
      {t('ui.tokenFrom')} <code className="wrap">{path}</code>
    </small>
  );
}

export function ModeBadge({ mode }: { mode: DisplayMode }) {
  const { t } = useI18n();
  return <span className={`badge badge-mode`}>{t(`mode.${mode}`)}</span>;
}

export interface Toast {
  id: number;
  text: string;
}

export function Toasts({ items, onDismiss }: { items: Toast[]; onDismiss: (id: number) => void }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <button key={t.id} className="toast" onClick={() => onDismiss(t.id)}>
          {t.text}
        </button>
      ))}
    </div>
  );
}

export function StatusBadge({ status }: { status: CampaignStatus }) {
  const { t } = useI18n();
  return <span className={`badge badge-${status}`}>{t(`status.${status}`)}</span>;
}

export function short(addr: string, n = 6): string {
  return addr.length > 2 * n + 3 ? `${addr.slice(0, n + 2)}…${addr.slice(-n)}` : addr;
}

/** Copies text; with sortie, a pigeon takes off from the button (a link on its way). */
export function Copy({ text, label, sortie = false }: { text: string; label?: string; sortie?: boolean }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      onClick={async (e) => {
        const from = e.currentTarget;
        await navigator.clipboard.writeText(text);
        if (sortie) fly(from, 1);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? t('ui.copied') : (label ?? t('ui.copy'))}
    </button>
  );
}

/**
 * Opens the device share sheet (KakaoTalk, messages, mail…) where the
 * browser has one (mostly phones); renders nothing elsewhere.
 */
export function Share({ url, title }: { url: string; title: string }) {
  const { t } = useI18n();
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return null;
  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      onClick={() => {
        // AbortError: the user closed the sheet.
        navigator.share({ title: 'Coo', text: t('camp.shareText', { title }), url }).catch(() => {});
      }}
    >
      {t('camp.share')}
    </button>
  );
}

export function Qr({ text, size = 180 }: { text: string; size?: number }) {
  const { t } = useI18n();
  const [src, setSrc] = useState('');
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(text, { margin: 1, width: size * 2, errorCorrectionLevel: 'M', color: { dark: '#1f2433', light: '#ffffff' } })
      .then((u) => live && setSrc(u))
      .catch(() => live && setSrc(''));
    return () => {
      live = false;
    };
  }, [text, size]);
  return src ? <img className="qr" src={src} width={size} height={size} alt={t('ui.qrAlt')} /> : <div className="qr" style={{ width: size, height: size }} />;
}

export function Notice({ kind = 'info', children }: { kind?: 'info' | 'warn' | 'error' | 'ok'; children: ReactNode }) {
  return <div className={`notice notice-${kind}`}>{children}</div>;
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="spinner-wrap">
      <span className="spinner" />
      {label && <span>{label}</span>}
    </div>
  );
}

export function fmtTime(unix: number): string {
  return unix ? new Date(unix * 1000).toLocaleString(locale()) : '—';
}

/** A numbered step indicator: steps before `current` are done. */
export function Steps({ labels, current }: { labels: string[]; current: number }) {
  return (
    <ol className="steps-bar">
      {labels.map((label, i) => (
        <li key={label} className={i < current ? 'done' : i === current ? 'current' : ''} aria-current={i === current ? 'step' : undefined}>
          <span className="steps-dot">{i < current ? '✓' : i + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  );
}

/** Where a transaction job is: the wallet signature, sending (n of total), inclusion in a block, done. */
export interface TxProgressState {
  phase: 'sign' | 'send' | 'block' | 'done';
  done: number;
  total: number;
  /** What the step means here (otherwise the link-registration wording). */
  words?: string;
}

const FLIGHT_STOPS = ['sign', 'send', 'block', 'done'] as const;
/** A stage that lasts longer than this gets a word about the wind. */
const WINDY_MS = 10_000;
/** Jobs that end sooner show no flight at all. */
const FLIGHT_DELAY_MS = 300;

/**
 * The pigeon flies a dotted route from stop to stop: signed, sent, in a
 * block, done. Within "send" it advances with the chunks sent. The words
 * under the route say the same for screen readers.
 */
export function TxProgress({ p }: { p: TxProgressState }) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  const [windy, setWindy] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setVisible(true), FLIGHT_DELAY_MS);
    return () => clearTimeout(id);
  }, []);
  const stage = `${p.phase}:${p.done}`;
  useEffect(() => {
    setWindy(false);
    const id = setTimeout(() => setWindy(true), WINDY_MS);
    return () => clearTimeout(id);
  }, [stage]);
  if (!visible) return null;
  const i = FLIGHT_STOPS.indexOf(p.phase);
  const within = p.phase === 'send' && p.total > 0 ? p.done / p.total : 0;
  const pct = Math.min(100, ((i + within) / (FLIGHT_STOPS.length - 1)) * 100);
  const words =
    p.words ??
    (p.phase === 'sign'
      ? t('progress.sign')
      : p.phase === 'send'
        ? t('progress.register', { done: p.done, total: p.total })
        : p.phase === 'block'
          ? t('progress.block')
          : t('progress.stepDone'));
  return (
    <div className="tx-flight" role="status" aria-live="polite">
      <div className="flight-track">
        <div className="flight-route" />
        {FLIGHT_STOPS.map((s, k) => (
          <span key={s} className={`flight-stop ${k <= i ? 'reached' : ''}`} style={{ left: `${(k / (FLIGHT_STOPS.length - 1)) * 100}%` }}>
            <span className="flight-label">{t(`progress.step.${s}`)}</span>
          </span>
        ))}
        <div className="flight-runner" style={{ transform: `translateX(${pct}%)` }}>
          <span className="flight-bird">
            <Pigeon size={34} flying />
          </span>
        </div>
      </div>
      <p className="muted small">
        {words}
        {windy && <> · {t('progress.windy')}</>}
      </p>
    </div>
  );
}

/** How much of a campaign was claimed, as one thin bar (campaign cards). */
export function ClaimMeter({ claimed, max }: { claimed: number; max: number }) {
  const { t } = useI18n();
  const left = Math.max(0, max - claimed);
  const p = max > 0 ? Math.min(1, claimed / max) : 0;
  return (
    <div className="claim-meter" role="img" aria-label={t('claimMeter.aria', { left, max })}>
      <span style={{ transform: `scaleX(${p})` }} />
    </div>
  );
}

