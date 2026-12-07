import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

import { useI18n } from '../i18n/react';
import type { AssetInfo } from '../lib/amount';
import { celebrate } from '../lib/feedback';
import { reducedMotion } from './Sortie';
import { Amount } from './ui';

type Stage = 'sealed' | 'opening' | 'open';

const OPEN_MS = 650;
const COUNT_MS = 900;
const FEATHERS = 14;

/**
 * The delivered gift as an envelope: tap the wax seal (or drag it off) and
 * the letter comes out, the amount counts up, feathers drift, then the
 * creator's message shows. With reduced motion it starts open, at the final
 * amount, without feathers.
 */
export function Letter({ amount, info, title, message }: { amount: bigint; info: AssetInfo | null; title: string; message: ReactNode }) {
  const { t } = useI18n();
  const still = reducedMotion();
  const [stage, setStage] = useState<Stage>(still ? 'open' : 'sealed');
  const shown = useCountUp(amount, stage === 'open' && !still);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const celebrated = useRef(false);

  const open = () => {
    if (stage !== 'sealed') return;
    setStage('opening');
    setTimeout(() => setStage('open'), OPEN_MS);
  };
  useEffect(() => {
    if (stage === 'open' && !celebrated.current) {
      celebrated.current = true;
      celebrate();
    }
  }, [stage]);

  return (
    <div className={`letter-scene stage-${stage}`}>
      <div className="env">
        <div className="env-back" />
        <div className="env-letter">
          <p className="eyebrow">{t('letter.for')}</p>
          <p className="gift-amount letter-amount">
            <Amount value={shown} info={info} />
          </p>
          <p className="gift-title">“{title}”</p>
        </div>
        <div className="env-front" />
        <div className="env-flap" />
        {stage === 'sealed' && (
          <button
            type="button"
            className="env-seal"
            aria-label={t('letter.open')}
            onClick={open}
            onPointerDown={(e) => {
              drag.current = { x: e.clientX, y: e.clientY };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d) return;
              const dx = e.clientX - d.x;
              const dy = e.clientY - d.y;
              e.currentTarget.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
              if (Math.hypot(dx, dy) > 50) {
                drag.current = null;
                open();
              }
            }}
            onPointerUp={(e) => {
              drag.current = null;
              e.currentTarget.style.transform = '';
            }}
          >
            <span aria-hidden="true">C</span>
          </button>
        )}
        {stage === 'open' && !still && <Feathers />}
      </div>
      {stage === 'sealed' && <p className="muted small letter-hint">{t('letter.hint')}</p>}
      {stage === 'open' && <div className="letter-after">{message}</div>}
    </div>
  );
}

/** The amount rising from 0 to its value (exact once done). */
function useCountUp(value: bigint, run: boolean): bigint {
  const [shown, setShown] = useState(run ? 0n : value);
  useEffect(() => {
    if (!run) {
      setShown(value);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / COUNT_MS);
      const eased = 1 - (1 - p) ** 3;
      setShown(p >= 1 ? value : (value * BigInt(Math.round(eased * 1000))) / 1000n);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, run]);
  return shown;
}

/** A burst of feathers drifting down from the letter (plain spans, transform/opacity only). */
function Feathers() {
  const [items] = useState(() =>
    Array.from({ length: FEATHERS }, (_, i) => ({
      x: (Math.random() - 0.5) * 340,
      y: 120 + Math.random() * 160,
      r: (Math.random() - 0.5) * 540,
      delay: Math.random() * 180,
      tone: i % 3,
    })),
  );
  return (
    <div className="feathers" aria-hidden="true">
      {items.map((f, i) => (
        <span
          key={i}
          className={`feather tone-${f.tone}`}
          style={{ '--fx': `${f.x}px`, '--fy': `${f.y}px`, '--fr': `${f.r}deg`, animationDelay: `${f.delay}ms` } as CSSProperties}
        />
      ))}
    </div>
  );
}
