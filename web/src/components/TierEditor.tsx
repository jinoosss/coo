import { useI18n } from '../i18n/react';
import type { AssetInfo } from '../lib/amount';
import { MAX_LINKS_PER_CAMPAIGN } from '../lib/coo';
import { MAX_TIERS, tierTotals, type TierRow } from '../lib/tiers';
import { AmountInput } from './AmountInput';
import { Amount } from './ui';

/** Quick starts: the shape of a plan, amounts to adjust. */
const PRESETS: { key: 'podium' | 'winner' | 'even'; rows: TierRow[] }[] = [
  {
    key: 'podium',
    rows: [
      { amount: '10', count: '1' },
      { amount: '5', count: '2' },
      { amount: '1', count: '7' },
    ],
  },
  {
    key: 'winner',
    rows: [
      { amount: '10', count: '1' },
      { amount: '1', count: '9' },
    ],
  },
  {
    key: 'even',
    rows: [
      { amount: '2', count: '5' },
      { amount: '1', count: '5' },
    ],
  },
];

/**
 * Gifts by amount: rows of "amount × links", a row added or removed in one
 * click, a few quick starts, and the total right below.
 */
export function TierEditor({ rows, onChange, info, presets = true }: { rows: TierRow[]; onChange: (rows: TierRow[]) => void; info: AssetInfo | null; presets?: boolean }) {
  const { t } = useI18n();
  const decimals = info?.decimals ?? null;
  const symbol = info?.symbol ?? t('create.f.units');
  const totals = decimals === null ? null : tierTotals(rows, decimals);
  const set = (i: number, patch: Partial<TierRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="tiers">
      {presets && (
        <div className="row gap-sm chips tier-presets">
          <span className="muted small">{t('tiers.quick')}</span>
          {PRESETS.map((p) => (
            <button key={p.key} type="button" className="chip" onClick={() => onChange(p.rows.map((r) => ({ ...r })))}>
              {t(`tiers.preset.${p.key}`)}
            </button>
          ))}
        </div>
      )}
      <div className="tier-rows" role="group" aria-label={t('tiers.label')}>
        {rows.map((r, i) => (
          <div className="tier-row" key={i}>
            <span className="tier-rank" aria-hidden="true">
              {i + 1}
            </span>
            <div className="tier-amount">
              <AmountInput
                value={r.amount}
                onChange={(amount) => set(i, { amount })}
                decimals={decimals}
                symbol={symbol}
                ariaLabel={t('tiers.amountAria', { n: i + 1 })}
                placeholder="0"
                hint={false}
              />
            </div>
            <span className="tier-unit">{symbol} ×</span>
            <input
              className="input tier-count"
              inputMode="numeric"
              aria-label={t('tiers.countAria', { n: i + 1 })}
              aria-invalid={!/^\d+$/.test(r.count) || Number(r.count) < 1}
              value={r.count}
              onChange={(e) => set(i, { count: e.target.value.replace(/\D/g, '') })}
            />
            <span className="tier-unit">{t('tiers.links')}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm tier-remove"
              aria-label={t('tiers.remove', { n: i + 1 })}
              disabled={rows.length <= 1}
              onClick={() => onChange(rows.filter((_, j) => j !== i))}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      <div className="row between tier-foot">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={rows.length >= MAX_TIERS}
          onClick={() => onChange([...rows, { amount: '', count: '1' }])}
        >
          + {t('tiers.add')}
        </button>
        <span className="tier-total">
          {totals?.ok && info ? (
            <>
              {t('tiers.total')} <strong><Amount value={totals.pot} info={info} /></strong> · {t('tiers.linkCount', { n: totals.count })}
            </>
          ) : (
            <span className="muted small">{totals && !totals.ok && totals.problem === 'count'
                ? t('tiers.badCount', { n: totals.row + 1 })
                : totals && !totals.ok && totals.problem === 'tooMany'
                  ? t('create.p.count', { max: MAX_LINKS_PER_CAMPAIGN })
                  : t('tiers.fill')}</span>
          )}
        </span>
      </div>
    </div>
  );
}
