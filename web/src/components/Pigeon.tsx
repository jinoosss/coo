import { useId } from 'react';

import { tokenMark } from '../lib/tokenMark';

/**
 * What Coo, the carrier pigeon, is up to. Each mood is a still scene; the
 * text next to it always says the same thing in words (the SVG is decorative).
 *
 * Coo is a round pigeon with a thick ink outline and a two-tone green collar
 * (the gno.land greens). It faces you while it stands still and turns side-on
 * (facing left) when it flies, with a big letter sealed by the gift's token.
 *
 * - normal: blinks, carries the envelope
 * - sleepy: dozing with Zzz (the keeper is resting)
 * - confused: worried brows, leaning over, a question mark (the chain does not answer)
 * - sign: holds up a sign (wrong network, or "paused" with stop)
 * - empty: nothing to carry (the gift was already taken)
 * - nest: asleep in its nest (the campaign is over)
 * - mailbox: next to an empty mailbox (all gifts are gone)
 * - sealed: the envelope has a wax seal (a PIN opens it)
 * - clock: holds a clock (ending within a day)
 * - lost: holds a map upside down (page not found)
 */
export type PigeonMood = 'normal' | 'sleepy' | 'confused' | 'sign' | 'stop' | 'empty' | 'nest' | 'mailbox' | 'sealed' | 'clock' | 'lost';

const INK = '#1f2433';
const HEAD = '#b3bcc4';
const BELLY = '#eeecf1';
const WING = '#98a1ab';
const STRIPE = '#3a3f4a';
const COLLAR = '#a9dcc9';
const COLLAR_DEEP = '#60ab96';
const FOOT = '#d0743f';
const BEAK = '#5c5862';
const BLUSH = '#f4a7a0';
const RED = '#e45d50';
const SEAL = '#c0392b';
const WOOD = '#8c6239';

const BODY = 'M22 72C22 38 40 22 60 22C80 22 98 38 98 72C98 96 82 108 60 108C38 108 22 96 22 72Z';
const SIDE_WING = 'M86 60C104 66 106 90 96 100C88 104 81 98 81 88C81 76 82 66 86 60Z';
const FEET = ['M42 104q-4 8 2 9q3-3 5 0q6-1 1-9z', 'M70 104q-4 8 2 9q3-3 5 0q6-1 1-9z'];

const line = { stroke: INK, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' } as const;

/** The round body with its grey head, two-tone collar and pale belly, clipped to the outline. */
function Body({ id }: { id: string }) {
  return (
    <>
      <clipPath id={id}>
        <path d={BODY} />
      </clipPath>
      <g clipPath={`url(#${id})`}>
        <rect width="120" height="120" fill={BELLY} />
        <path d="M0 0H120V54Q60 66 0 54Z" fill={HEAD} />
        <path d="M0 54Q60 66 120 54V62Q60 74 0 62Z" fill={COLLAR} />
        <path d="M0 62Q60 74 120 62V68Q60 80 0 68Z" fill={COLLAR_DEEP} />
        <path d="M30 40Q30 28 42 26" stroke="#fff" strokeWidth="4" opacity=".45" fill="none" strokeLinecap="round" />
      </g>
      <path d={BODY} {...line} strokeWidth="3.5" />
    </>
  );
}

function Beak() {
  return (
    <>
      <ellipse cx="60" cy="45" rx="4.5" ry="2.2" fill="#fff" stroke={INK} strokeWidth="1.5" />
      <path d="M53.5 48.5Q60 46 66.5 48.5Q64 56 60 57Q56 56 53.5 48.5Z" fill={BEAK} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
    </>
  );
}

function Envelope({ x, y, rot = 0, seal = false }: { x: number; y: number; rot?: number; seal?: boolean }) {
  return (
    <g className="envelope" transform={`rotate(${rot} ${x + 14} ${y + 9.5})`}>
      <rect x={x} y={y} width="28" height="19" rx="3" fill="#fff" stroke={INK} strokeWidth="2.5" />
      <path d={`M${x + 1} ${y + 2}l13 9.5 13-9.5`} stroke={RED} strokeWidth="2.5" fill="none" strokeLinejoin="round" />
      {seal && <circle cx={x + 14} cy={y + 10.5} r="4.5" fill={SEAL} stroke={INK} strokeWidth="1.5" />}
    </g>
  );
}

/** The gift a flying pigeon carries: its token is drawn as the seal on the letter. */
export interface PigeonToken {
  asset: string;
  symbol: string;
  /** Its logo (lib/tokenLogos.ts); without one the coin shows the symbol's first letter. */
  logo?: string | null;
}

export function Pigeon({
  size = 120,
  flying = false,
  mood = 'normal',
  token = null,
}: {
  size?: number;
  flying?: boolean;
  mood?: PigeonMood;
  /** Flying only: seal the letter with this token's coin (else a plain wax seal). */
  token?: PigeonToken | null;
}) {
  const clip = `pg${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const asleep = mood === 'sleepy' || mood === 'nest';
  const carries = mood === 'normal' || mood === 'sealed' || mood === 'confused';
  const cls = ['pigeon', flying ? 'flying' : '', `mood-${mood}`].filter(Boolean).join(' ');
  if (flying) return <FlyingCoo size={size} cls={cls} clip={clip} letter={carries} token={token} />;
  const showFeet = mood !== 'nest';

  const body = (
    <>
      {/* Dark mode: a pale sticker edge so the ink outline does not sink into the night. */}
      <g className="halo">
        <path d={BODY} />
        <path d={SIDE_WING} />
        {showFeet && FEET.map((d) => <path key={d} d={d} />)}
      </g>
      {mood === 'mailbox' && (
        <g className="mailbox">
          <rect x="9" y="58" width="5" height="50" fill={WOOD} stroke={INK} strokeWidth="2" />
          <rect x="0" y="40" width="24" height="22" rx="10" fill={RED} stroke={INK} strokeWidth="2.5" />
          <rect x="4" y="47" width="14" height="8" rx="3" fill="#fff6ef" stroke={INK} strokeWidth="1.5" />
          <path d="M20 42V30h7v6h-7" fill="#f2a541" stroke={INK} strokeWidth="1.5" strokeLinejoin="round" />
        </g>
      )}
      <Body id={clip} />
      <g className="wing">
        <path d={SIDE_WING} {...line} strokeWidth="3" style={{ fill: WING }} />
        <path d="M84 78q6-4 12 0M84 87q6-4 12 0" {...line} stroke={STRIPE} strokeWidth="3" />
      </g>
      {asleep ? (
        <path d="M38 48q5 4 10 0M72 48q5 4 10 0" {...line} strokeWidth="3" />
      ) : (
        <g className="eye">
          <circle cx="43" cy="47" r="5.5" fill={INK} />
          <circle cx="77" cy="47" r="5.5" fill={INK} />
          <circle cx="44.8" cy="45.2" r="1.8" fill="#fff" />
          <circle cx="78.8" cy="45.2" r="1.8" fill="#fff" />
        </g>
      )}
      {mood === 'confused' && <path d="M35 37l10 3M85 37l-10 3" {...line} strokeWidth="2.5" />}
      <ellipse cx="35" cy="56" rx="5" ry="3" fill={BLUSH} opacity=".6" />
      <ellipse cx="85" cy="56" rx="5" ry="3" fill={BLUSH} opacity=".6" />
      <Beak />
      {showFeet &&
        FEET.map((d) => <path key={d} d={d} fill={FOOT} stroke={INK} strokeWidth="2.2" strokeLinejoin="round" />)}
      {carries && <Envelope x={46} y={76} rot={-6} seal={mood === 'sealed'} />}
      {mood === 'nest' && (
        <g className="nest">
          <ellipse cx="60" cy="104" rx="52" ry="13" fill="#b98b5a" stroke={INK} strokeWidth="3" />
          <path d="M16 100q44 12 88 0M22 108q38 8 76 0" {...line} stroke={WOOD} strokeWidth="2.5" />
        </g>
      )}
      {mood === 'clock' && (
        <g className="clock">
          <path d="M50 74l-4-4m28 4l4-4" {...line} strokeWidth="3" />
          <circle cx="60" cy="88" r="14" fill="#fff" stroke={INK} strokeWidth="3" />
          <path d="M60 79v9l6 4" {...line} stroke={RED} strokeWidth="3" />
        </g>
      )}
      {mood === 'lost' && (
        <g className="map" transform="rotate(180 60 88)">
          <path d="M38 78l15-5 15 5 15-5v26l-15 5-15-5-15 5z" fill="#f6e7c1" stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
          <path d="M53 73v26m15-21v26" stroke="#b98b5a" strokeWidth="1.5" />
          <path d="M42 92l8-6 7 5 8-7 12 4" stroke={RED} strokeWidth="2" fill="none" strokeDasharray="3 2" />
        </g>
      )}
    </>
  );

  return (
    <svg className={cls} width={size} height={size} viewBox="0 0 120 120" aria-hidden="true" overflow="visible">
      <g className="pigeon-body">{body}</g>
      {mood === 'sleepy' && (
        <g className="zzz" fill="#6b7183" fontWeight="900" fontFamily="system-ui, sans-serif">
          <text x="14" y="30" fontSize="13">
            z
          </text>
          <text x="2" y="18" fontSize="17">
            Z
          </text>
        </g>
      )}
      {mood === 'confused' && (
        <text className="qmark" x="96" y="30" fontSize="26" fontWeight="900" fill={RED} fontFamily="system-ui, sans-serif">
          ?
        </text>
      )}
      {(mood === 'sign' || mood === 'stop') && (
        <g className="signboard">
          <rect x="100" y="34" width="3.5" height="62" fill={WOOD} stroke={INK} strokeWidth="1.5" />
          {mood === 'stop' ? (
            <path d="M92 14h20l8 8v18l-8 8H92l-8-8V22z" fill={RED} stroke={INK} strokeWidth="2.5" />
          ) : (
            <rect x="84" y="12" width="36" height="26" rx="4" fill="#f2a541" stroke={INK} strokeWidth="2.5" />
          )}
          <text x="102" y={mood === 'stop' ? 35.5 : 32} fontSize={mood === 'stop' ? 10 : 18} fontWeight="900" fill="#fff" textAnchor="middle" fontFamily="system-ui, sans-serif">
            {mood === 'stop' ? 'STOP' : '!'}
          </text>
        </g>
      )}
    </svg>
  );
}

const FAR = '#828b96';
const SIDE_BODY = 'M22 58C22 38 40 30 60 32C86 34 102 50 100 68C98 86 80 94 60 92C38 90 22 78 22 58Z';
const NEAR_WING = 'M56 50C60 30 76 12 100 6C96 24 88 40 72 54Z';
const FAR_WING = 'M66 44C72 26 86 14 106 12C100 28 92 40 80 50Z';
const TAIL = 'M94 62L117 54L113 74L96 78Z';
/** The letter hangs from the feet, twice the size of the one Coo holds standing. */
const LETTER = { x: 38, y: 95, w: 48, h: 32 };

/** Coo in flight, side-on and facing left (the flock mirrors it), wings flapping (CSS). */
function FlyingCoo({ size, cls, clip, letter, token }: { size: number; cls: string; clip: string; letter: boolean; token: PigeonToken | null }) {
  const { x, y, w, h } = LETTER;
  return (
    <svg className={cls} width={size} height={size} viewBox="0 0 120 120" aria-hidden="true" overflow="visible">
      <g transform="translate(0 -8)">
        <g className="halo">
          <path d={TAIL} />
          <path d={SIDE_BODY} />
          {letter && <rect x={x} y={y} width={w} height={h} rx="4" />}
        </g>
        <g className="wing wing-far">
          <path d={FAR_WING} {...line} strokeWidth="3" style={{ fill: FAR }} />
        </g>
        <path d={TAIL} {...line} strokeWidth="3" style={{ fill: WING }} />
        <path d="M110 57l2 16" {...line} stroke={STRIPE} strokeWidth="2.6" />
        <clipPath id={clip}>
          <path d={SIDE_BODY} />
        </clipPath>
        <g clipPath={`url(#${clip})`}>
          <rect width="120" height="120" fill={HEAD} />
          <ellipse cx="66" cy="90" rx="40" ry="16" fill={BELLY} />
          <path d="M44 26Q56 58 40 100" stroke={COLLAR} strokeWidth="9" fill="none" />
          <path d="M53 26Q65 58 49 100" stroke={COLLAR_DEEP} strokeWidth="7" fill="none" />
          <path d="M30 46Q32 38 40 35" stroke="#fff" strokeWidth="4" opacity=".45" fill="none" strokeLinecap="round" />
        </g>
        <path d={SIDE_BODY} {...line} strokeWidth="3.5" />
        <g className="eye">
          <circle cx="34" cy="50" r="5" fill={INK} />
          <circle cx="35.6" cy="48.4" r="1.7" fill="#fff" />
        </g>
        <ellipse cx="38" cy="61" rx="4.5" ry="2.6" fill={BLUSH} opacity=".6" />
        <ellipse cx="25" cy="53.5" rx="2.6" ry="2" fill="#fff" stroke={INK} strokeWidth="1.4" />
        <path d="M24 55Q15 56 10 60Q17 64 25 61Z" fill={BEAK} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
        <path d="M56 91l-3 5M68 91l-1 5" {...line} stroke={FOOT} strokeWidth="3" />
        {letter && (
          <g className="envelope">
            <rect x={x} y={y} width={w} height={h} rx="4" fill="#fff" stroke={INK} strokeWidth="2.8" />
            <path d={`M${x + 1.5} ${y + 3}l${w / 2 - 1.5} ${h / 2} ${w / 2 - 1.5}-${h / 2}`} stroke={RED} strokeWidth="2.8" fill="none" strokeLinejoin="round" />
            <Seal cx={x + w / 2} cy={y + h * 0.58} r={h * 0.36} token={token} clip={`${clip}-seal`} />
          </g>
        )}
        <g className="wing wing-near">
          <path d={NEAR_WING} {...line} strokeWidth="3" style={{ fill: WING }} />
          <path d="M70 36q8 0 16-8M66 44q9 0 16-6" {...line} stroke={STRIPE} strokeWidth="2.6" />
        </g>
      </g>
    </svg>
  );
}

/** The seal on a flying letter: the token's logo or coin, or plain red wax when the token is not known. */
function Seal({ cx, cy, r, token, clip }: { cx: number; cy: number; r: number; token: PigeonToken | null; clip: string }) {
  if (!token) return <circle cx={cx} cy={cy} r={r * 0.75} fill={SEAL} stroke={INK} strokeWidth="2" />;
  if (token.logo) {
    return (
      <g className="token-coin">
        <clipPath id={clip}>
          <circle cx={cx} cy={cy} r={r} />
        </clipPath>
        <circle cx={cx} cy={cy} r={r} fill="#fff" />
        <image href={token.logo} x={cx - r} y={cy - r} width={r * 2} height={r * 2} clipPath={`url(#${clip})`} preserveAspectRatio="xMidYMid slice" />
        <circle cx={cx} cy={cy} r={r} fill="none" stroke={INK} strokeWidth="2.4" />
      </g>
    );
  }
  const mark = tokenMark(token.asset, token.symbol);
  const [fill, ring] = mark.kind === 'native' ? ['#2f8f74', '#1d6a55'] : [`hsl(${mark.hue} 60% 46%)`, `hsl(${mark.hue} 60% 32%)`];
  return (
    <g className="token-coin">
      <circle cx={cx} cy={cy} r={r} fill={fill} stroke={INK} strokeWidth="2.4" />
      <circle cx={cx} cy={cy} r={r * 0.74} fill="none" stroke={ring} strokeWidth="1.4" />
      {mark.kind === 'native' ? (
        <path
          d={`M${cx - r * 0.45} ${cy + r * 0.35}C${cx - r * 0.4} ${cy - r * 0.4} ${cx + r * 0.1} ${cy - r * 0.55} ${cx + r * 0.5} ${cy - r * 0.5}C${cx + r * 0.45} ${cy + r * 0.05} ${cx} ${cy + r * 0.45} ${cx - r * 0.45} ${cy + r * 0.35}Z`}
          fill="#fff"
        />
      ) : (
        <text x={cx} y={cy + r * 0.38} fontSize={r * 1.15} fontWeight="900" fill="#fff" textAnchor="middle" fontFamily="system-ui, sans-serif">
          {mark.letter}
        </text>
      )}
    </g>
  );
}
