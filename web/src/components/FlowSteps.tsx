import type { ReactNode } from 'react';

import { useI18n } from '../i18n/react';
import { currentStep, walletAsk, type FlowStep } from '../lib/flowSteps';

/**
 * The steps of setting up a campaign, in order (lib/flowSteps.ts): what each
 * one does, what Adena will show for it (a transaction or a free signature
 * request), what it costs, and where it is. The current step's state is
 * announced to screen readers as it changes.
 */
export function FlowSteps({
  steps,
  site,
  perTx,
  cost,
}: {
  steps: FlowStep[];
  /** The site the link-key message names. */
  site: string;
  /** Gifts per transaction of a QR campaign built in parts. */
  perTx?: number;
  /** What a step costs (transactions), or null. */
  cost?: (s: FlowStep) => ReactNode;
}) {
  const { t } = useI18n();
  const current = currentStep(steps);
  const registers = steps.filter((s) => s.kind === 'register');
  const title = (s: FlowStep): string => {
    switch (s.kind) {
      case 'create':
        return s.gifts !== undefined && steps.some((x) => x.kind === 'topUp') ? t('flow.step.createPart', { n: s.gifts }) : t('flow.step.create');
      case 'topUp':
        return t('flow.step.topUp', { n: s.gifts ?? 0, i: s.part?.i ?? 1, of: s.part?.of ?? 1 });
      case 'sign':
        return t('flow.step.sign');
      case 'register':
        if (s.qr) return t('flow.step.registerQr');
        return registers.length === 1 ? t('flow.step.register', { n: s.links?.to ?? 0 }) : t('flow.step.registerRange', { from: s.links?.from ?? 0, to: s.links?.to ?? 0 });
      case 'done':
        return t('flow.step.done');
    }
  };
  const why = (s: FlowStep): string => {
    switch (s.kind) {
      case 'create':
        return t('flow.why.create');
      case 'topUp':
        return t('flow.why.topUp', { max: perTx ?? 0 });
      case 'sign':
        return t('flow.why.sign', { site });
      case 'register':
        return t('flow.why.register');
      case 'done':
        return t('flow.why.done');
    }
  };
  const stateText = (s: FlowStep): string | null => {
    switch (s.state) {
      case 'preparing':
        return t('flow.state.preparing');
      case 'wallet':
        return walletAsk(s.kind) === 'signature' ? t('flow.state.walletSig') : t('flow.state.walletTx');
      case 'confirming':
        return t('flow.state.confirming');
      case 'done':
        return t('flow.state.done');
      case 'failed':
        return t('flow.state.failed', { error: s.error ?? '' });
      default:
        return null;
    }
  };
  const live = current && current.state !== 'todo' ? `${title(current)}: ${stateText(current) ?? ''}` : '';

  return (
    <div className="flow">
      <h3 className="flow-title">{t('flow.title')}</h3>
      <p className="muted small">{t('flow.intro')}</p>
      <ol className="flow-steps">
        {steps.map((s, i) => {
          const ask = walletAsk(s.kind);
          const text = stateText(s);
          const active = current?.id === s.id;
          return (
            <li key={s.id} className={`flow-step flow-${s.state}`} aria-current={active ? 'step' : undefined}>
              <span className="flow-mark" aria-hidden="true">
                {s.state === 'done' ? '✓' : s.state === 'failed' ? '!' : i + 1}
              </span>
              <div className="flow-body">
                <div className="row gap-sm flow-head">
                  <strong>{title(s)}</strong>
                  {ask && <span className="badge">{ask === 'signature' ? t('flow.ask.sig') : t('flow.ask.tx')}</span>}
                </div>
                <p className="muted small">{why(s)}</p>
                {s.state !== 'done' && cost?.(s)}
                {text && s.state !== 'todo' && (
                  <p className={`small ${s.state === 'failed' ? 'field-error' : s.state === 'wallet' ? 'warn-text' : 'muted'}`}>
                    {(s.state === 'preparing' || s.state === 'confirming') && <span className="spinner flow-spinner" aria-hidden="true" />}
                    {text}
                  </p>
                )}
                {s.txHash && (
                  <p className="muted small">
                    {t('flow.tx')} <code className="wrap">{s.txHash}</code>
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <p className="sr-only" role="status" aria-live="polite">
        {live}
      </p>
    </div>
  );
}
