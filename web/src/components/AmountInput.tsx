import { useState } from 'react';

import { useI18n } from '../i18n/react';
import { amountProblem, cleanAmountInput, smallestUnit } from '../lib/amount';

/**
 * An amount field that knows the token's precision: it keeps digits and one
 * point, never more fraction digits than the token has (GNOT: 6), and says
 * so right under the field instead of letting "0.0000001" look accepted.
 * decimals null: the token is not known yet, anything numeric is kept.
 */
export function AmountInput({
  value,
  onChange,
  decimals,
  symbol,
  className = 'input',
  placeholder,
  ariaLabel,
  allowEmpty = false,
  hint = true,
}: {
  value: string;
  onChange: (v: string) => void;
  decimals: number | null;
  symbol: string;
  className?: string;
  placeholder?: string;
  ariaLabel?: string;
  /** Empty or 0 is fine (e.g. "add nothing to the pot"). */
  allowEmpty?: boolean;
  /** Show the precision under the field while it is fine (off for inline fields). */
  hint?: boolean;
}) {
  const { t } = useI18n();
  const [clipped, setClipped] = useState(false);
  const problem = decimals === null ? null : amountProblem(value, decimals);
  const shown = allowEmpty && (problem === 'empty' || problem === 'zero') ? null : problem;
  const message =
    decimals === null
      ? null
      : clipped || shown === 'tooPrecise'
        ? decimals === 0
          ? t('amount.whole', { symbol })
          : t('amount.tooPrecise', { symbol, d: decimals, min: smallestUnit(decimals) })
        : shown === 'invalid'
          ? t('amount.invalid')
          : shown === 'zero'
            ? t('amount.zero')
            : null;
  return (
    <>
      <input
        className={className}
        inputMode={decimals === 0 ? 'numeric' : 'decimal'}
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-invalid={!!message}
        onChange={(e) => {
          const c = cleanAmountInput(e.target.value, decimals ?? 18);
          setClipped(c.clipped);
          onChange(c.value);
        }}
        onBlur={() => {
          setClipped(false);
          // "1." → "1", ".5" → "0.5"
          if (/^\.\d/.test(value)) onChange(`0${value}`);
          else if (value.endsWith('.')) onChange(value.slice(0, -1));
        }}
      />
      {message ? (
        <small className="field-error" role="alert">
          {message}
        </small>
      ) : (
        hint && decimals !== null && decimals > 0 && <small className="muted">{t('amount.hint', { d: decimals, min: smallestUnit(decimals), symbol })}</small>
      )}
    </>
  );
}
