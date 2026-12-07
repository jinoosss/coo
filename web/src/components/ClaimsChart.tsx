import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

import { locale } from '../i18n/core';
import { useI18n } from '../i18n/react';
import { fmtTime, short } from './ui';

export interface ClaimPoint {
  /** unix seconds */
  t: number;
  recipient?: string;
}

const H = 200;
const M = { top: 16, right: 76, bottom: 28, left: 40 };

/** 0 / 1 / 2 / 5 × 10^k steps, about `count` of them up to max. */
function niceTicks(max: number, count = 4): number[] {
  const raw = Math.max(1, max) / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw;
  const top = Math.ceil(Math.max(1, max) / step) * step;
  const out: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) out.push(Math.round(v));
  return out;
}

function fmtTick(t: number, span: number): string {
  const d = new Date(t * 1000);
  if (span < 10 * 60) return d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  if (span < 2 * 86400) return d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString(locale(), { month: 'short', day: 'numeric' });
}

const TIP_HALF = 90; // half the tooltip's max width, keeps it inside the card

/**
 * Cumulative claims over time: one series (no legend, the title names it),
 * a step line with a light wash, an end label, a hairline at the link total,
 * a snapping crosshair tooltip, and a table view for every value.
 */
export function ClaimsChart({ claims, start, end, total }: { claims: ClaimPoint[]; start: number; end: number; total: number }) {
  const { t } = useI18n();
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.max(280, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pts = useMemo(() => [...claims].sort((a, b) => a.t - b.t), [claims]);
  const withRecipients = pts.some((p) => p.recipient);
  const t0 = Math.min(start, pts[0]?.t ?? start);
  const t1 = Math.max(end, pts[pts.length - 1]?.t ?? end, t0 + 60);
  const yTicks = niceTicks(Math.max(total, pts.length));
  const yMax = yTicks[yTicks.length - 1]!;
  const iw = width - M.left - M.right;
  const ih = H - M.top - M.bottom;
  const x = (t: number) => M.left + ((t - t0) / (t1 - t0)) * iw;
  const y = (v: number) => M.top + ih - (v / yMax) * ih;

  let line = `M${x(t0)},${y(0)}`;
  pts.forEach((p, i) => (line += ` H${x(p.t)} V${y(i + 1)}`));
  line += ` H${x(t1)}`;
  const area = `${line} V${y(0)} H${x(t0)} Z`;
  // Up to four ticks; drop any whose label repeats the previous one.
  const xTicks = [0, 1 / 3, 2 / 3, 1]
    .map((f, i) => ({ t: t0 + f * (t1 - t0), i, label: fmtTick(t0 + f * (t1 - t0), t1 - t0) }))
    .filter((tk, i, all) => i === 0 || tk.label !== all[i - 1]!.label);

  const nearest = (px: number) => {
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(x(pts[i]!.t) - px) < Math.abs(x(pts[best]!.t) - px)) best = i;
    return best;
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!pts.length) return;
    const r = e.currentTarget.getBoundingClientRect();
    setHover(nearest(((e.clientX - r.left) / r.width) * width));
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (!pts.length) return;
    if (e.key === 'ArrowRight') setHover((h) => Math.min(pts.length - 1, (h ?? -1) + 1));
    else if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? pts.length) - 1));
    else if (e.key === 'Escape') setHover(null);
    else return;
    e.preventDefault();
  };

  const h = hover !== null ? pts[hover] : undefined;
  const hx = h ? x(h.t) : 0;

  return (
    <div className="chart" ref={wrap}>
      {pts.length === 0 ? (
        <p className="muted small">{t('chart.empty')}</p>
      ) : (
        <>
          <svg
            width={width}
            height={H}
            viewBox={`0 0 ${width} ${H}`}
            role="img"
            aria-label={t('chart.aria', { n: pts.length, total })}
            tabIndex={0}
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
            onKeyDown={onKey}
            onFocus={() => setHover((v) => v ?? pts.length - 1)}
            onBlur={() => setHover(null)}
          >
            {yTicks.map((v) => (
              <g key={v}>
                <line className="chart-grid" x1={M.left} x2={M.left + iw} y1={y(v)} y2={y(v)} />
                <text className="chart-tick" x={M.left - 8} y={y(v)} dy="0.32em" textAnchor="end">
                  {v.toLocaleString('en-US')}
                </text>
              </g>
            ))}
            {xTicks.map((tk) => (
              <text key={tk.i} className="chart-tick" x={x(tk.t)} y={H - 8} textAnchor={tk.i === 0 ? 'start' : tk.i === 3 ? 'end' : 'middle'}>
                {tk.label}
              </text>
            ))}
            {total <= yMax && (
              <>
                <line className="chart-goal" x1={M.left} x2={M.left + iw} y1={y(total)} y2={y(total)} />
                <text className="chart-tick" x={M.left + iw + 8} y={y(total)} dy="0.32em">
                  {t('chart.links', { n: total })}
                </text>
              </>
            )}
            <path className="chart-area" d={area} />
            <path className="chart-line" d={line} />
            <circle className="chart-dot" cx={x(t1)} cy={y(pts.length)} r={4} />
            {(total > yMax || Math.abs(y(pts.length) - y(total)) > 14) && (
              <text className="chart-label" x={x(t1) + 8} y={y(pts.length)} dy="0.32em">
                {t('chart.claimed', { n: pts.length })}
              </text>
            )}
            {h && (
              <>
                <line className="chart-crosshair" x1={hx} x2={hx} y1={M.top} y2={M.top + ih} />
                <circle className="chart-dot" cx={hx} cy={y(hover! + 1)} r={4} />
              </>
            )}
          </svg>
          {h && (
            <div className="chart-tooltip" style={{ left: Math.min(Math.max(hx, TIP_HALF), width - TIP_HALF), top: y(hover! + 1) - 12 }}>
              <strong>{hover! ? t('chart.claims', { n: hover! + 1 }) : t('chart.claim')}</strong>
              <span>{fmtTime(h.t)}</span>
              {h.recipient && <span className="mono">{short(h.recipient, 4)}</span>}
            </div>
          )}
        </>
      )}
      {pts.length > 0 && (
        // The public page passes no recipients: no empty column for them.
        <details className="chart-table">
          <summary>{t('chart.table')}</summary>
          <table className="table">
            <thead>
              <tr>
                <th>#</th>
                <th>{t('chart.claimedAt')}</th>
                {withRecipients && <th>{t('chart.recipient')}</th>}
              </tr>
            </thead>
            <tbody>
              {pts.map((p, i) => (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>{fmtTime(p.t)}</td>
                  {withRecipients && <td className="mono small">{p.recipient ?? '—'}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}
