import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { useAssetInfo } from '../assets';
import { localStore } from '../lib/storage';
import { useTokenLogo } from '../lib/tokenLogos';
import { useRecentCampaigns } from '../recentCampaigns';
import { Pigeon } from './Pigeon';
import { onCrumbs } from './Sortie';

/**
 * One pigeon per recent campaign (the ones on the home page: at most six, three
 * on a phone), wandering around the viewport and darting away from the pointer
 * (mouse or touch). A pigeon whose campaign is open carries a letter sealed
 * with its token; the others fly empty-handed. With no campaign at all a
 * single empty-handed pigeon keeps the sky company. Purely decorative: pointer-events are off, it is
 * hidden from assistive tech and in print, and it stays grounded when the
 * user prefers reduced motion. Positions are written straight to the DOM in
 * a requestAnimationFrame loop, so React does not re-render per frame.
 */

const SIZE = 54; // px, rendered pigeon size
const CRUISE = 70; // px/s, wandering speed
const MAX_CRUISE = 150;
const MAX_FLEE = 520;
const FLEE_RADIUS = 170; // px around the pointer
const FLEE_ACCEL = 2600; // px/s² at the pointer, fading to 0 at the radius
const EDGE = 70; // px, soft margin that turns birds back inside
const SEPARATION = 80; // px, birds keep this far apart

interface Bird {
  x: number;
  y: number;
  vx: number;
  vy: number;
  heading: number; // wander angle (rad)
  facingRight: boolean;
  scared: number; // seconds left of the panic flap
  el: HTMLDivElement | null;
  body: HTMLDivElement | null;
  tilt: HTMLDivElement | null;
}

const STORAGE_KEY = 'coo:flock';
const listeners = new Set<() => void>();

function readEnabled(): boolean {
  return localStore.getItem(STORAGE_KEY) !== 'off';
}

let enabled = typeof window === 'undefined' ? false : readEnabled();

export function setFlockEnabled(on: boolean) {
  enabled = on;
  localStore.setItem(STORAGE_KEY, on ? 'on' : 'off');
  listeners.forEach((fn) => fn());
}

export function useFlockEnabled(): boolean {
  return useSyncExternalStore(
    (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    () => enabled,
    () => false,
  );
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return;
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

export function Flock() {
  const on = useFlockEnabled();
  const reduced = useReducedMotion();
  if (!on || reduced) return null;
  return <RecentCampaignFlock />;
}

/** At most this many birds on a phone-sized screen. */
const PHONE_MAX = 3;

function RecentCampaignFlock() {
  const recent = useRecentCampaigns();
  // Wait for the list so the birds do not appear and then change; a failed lookup still gets one bird.
  if (!recent.data && !recent.error) return null;
  const max = innerWidth < 640 ? PHONE_MAX : Infinity;
  const assets = (recent.data ?? []).slice(0, max).map((c) => (c.status === 'active' ? c.asset : null));
  return <FlockCanvas assets={assets.length > 0 ? assets : [null]} />;
}

/** A flock bird: carries its campaign's token (an open campaign), or nothing. */
function FlockBird({ asset }: { asset: string | null }) {
  const info = useAssetInfo(asset ?? undefined);
  const logo = useTokenLogo(asset);
  return <Pigeon size={SIZE} flying mood={asset ? 'normal' : 'empty'} token={asset ? { asset, symbol: info?.symbol ?? '', logo } : null} />;
}

function FlockCanvas({ assets }: { assets: (string | null)[] }) {
  const count = assets.length;
  const birds = useRef<Bird[]>([]);

  if (birds.current.length !== count) {
    const w = innerWidth;
    const h = innerHeight;
    birds.current = Array.from({ length: count }, (_, i) => {
      const heading = Math.random() * Math.PI * 2;
      return {
        // Spread them out so they do not start in a clump.
        x: ((i + 0.5) / count) * (w - SIZE),
        y: EDGE + Math.random() * Math.max(1, h * 0.5 - EDGE),
        vx: Math.cos(heading) * CRUISE,
        vy: Math.sin(heading) * CRUISE,
        heading,
        facingRight: Math.cos(heading) > 0,
        scared: 0,
        el: null,
        body: null,
        tilt: null,
      };
    });
  }

  useEffect(() => {
    let pointer: { x: number; y: number } | null = null;
    // Crumbs from a long press (Sortie.tsx): the birds come to eat for a while.
    let food: { x: number; y: number; until: number } | null = null;
    const offCrumbs = onCrumbs((x, y) => {
      food = { x, y, until: performance.now() + 6000 };
    });
    let clearTouch: ReturnType<typeof setTimeout> | undefined;

    const onMove = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
      if (e.pointerType !== 'mouse') {
        // Touch has no hover: the finger scares them briefly, then lets go.
        clearTimeout(clearTouch);
        clearTouch = setTimeout(() => (pointer = null), 600);
      }
    };
    const onLeave = (e: PointerEvent | MouseEvent) => {
      if (!('relatedTarget' in e) || !e.relatedTarget) pointer = null;
    };
    addEventListener('pointermove', onMove, { passive: true });
    addEventListener('pointerdown', onMove, { passive: true });
    document.addEventListener('mouseout', onLeave);

    let last = performance.now();
    let raf = 0;

    const step = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const w = innerWidth;
      const h = innerHeight;
      const list = birds.current;
      if (food && now > food.until) food = null;

      for (const b of list) {
        // Wander: drift the heading and steer toward it.
        b.heading += (Math.random() - 0.5) * 2.4 * dt;
        let ax = (Math.cos(b.heading) * CRUISE - b.vx) * 1.2;
        let ay = (Math.sin(b.heading) * CRUISE * 0.6 - b.vy) * 1.2;

        // Come to the crumbs (and ignore the pointer, which dropped them).
        if (food) {
          const dx = food.x - (b.x + SIZE / 2);
          const dy = food.y - SIZE / 2 - (b.y + SIZE / 2);
          const d = Math.hypot(dx, dy) || 1;
          ax += (dx / d) * Math.min(1400, d * 7);
          ay += (dy / d) * Math.min(1400, d * 7);
          if (d < 70) {
            // Hover and peck: bleed off speed near the food.
            ax -= b.vx * 4;
            ay -= b.vy * 4;
          }
          b.heading = Math.atan2(dy, dx);
        }
        // Flee the pointer (measured from the bird's centre).
        else if (pointer) {
          const dx = b.x + SIZE / 2 - pointer.x;
          const dy = b.y + SIZE / 2 - pointer.y;
          const d = Math.hypot(dx, dy) || 1;
          if (d < FLEE_RADIUS) {
            const f = FLEE_ACCEL * (1 - d / FLEE_RADIUS) ** 2;
            ax += (dx / d) * f;
            ay += (dy / d) * f;
            b.heading = Math.atan2(dy, dx); // keep going that way afterwards
            b.scared = 0.8;
          }
        }

        // Keep a little distance from the others.
        for (const o of list) {
          if (o === b) continue;
          const dx = b.x - o.x;
          const dy = b.y - o.y;
          const d = Math.hypot(dx, dy) || 1;
          if (d < SEPARATION) {
            ax += (dx / d) * 300 * (1 - d / SEPARATION);
            ay += (dy / d) * 300 * (1 - d / SEPARATION);
          }
        }

        // Turn back from the edges.
        if (b.x < EDGE) ax += (EDGE - b.x) * 12;
        if (b.x > w - SIZE - EDGE) ax -= (b.x - (w - SIZE - EDGE)) * 12;
        if (b.y < EDGE) ay += (EDGE - b.y) * 12;
        if (b.y > h - SIZE - EDGE) ay -= (b.y - (h - SIZE - EDGE)) * 12;
        if (b.x < 0 || b.x > w - SIZE) b.heading = Math.PI - b.heading;
        if (b.y < 0 || b.y > h - SIZE) b.heading = -b.heading;

        b.vx += ax * dt;
        b.vy += ay * dt;
        const max = b.scared > 0 ? MAX_FLEE : MAX_CRUISE;
        const speed = Math.hypot(b.vx, b.vy);
        if (speed > max) {
          b.vx = (b.vx / speed) * max;
          b.vy = (b.vy / speed) * max;
        }
        b.x = Math.min(Math.max(b.x + b.vx * dt, -SIZE / 2), w - SIZE / 2);
        b.y = Math.min(Math.max(b.y + b.vy * dt, -SIZE / 2), h - SIZE / 2);
        b.scared = Math.max(0, b.scared - dt);

        // The artwork faces left; flip with a little hysteresis to avoid jitter.
        if (b.vx > 25) b.facingRight = true;
        else if (b.vx < -25) b.facingRight = false;
        const tilt = Math.max(-25, Math.min(25, (Math.atan2(b.vy, Math.abs(b.vx)) * 180) / Math.PI));

        if (b.el) b.el.style.transform = `translate3d(${b.x.toFixed(1)}px, ${b.y.toFixed(1)}px, 0)`;
        // Flip instantly (a transition would squash the bird mid-turn); only the tilt eases.
        if (b.body) {
          b.body.style.transform = b.facingRight ? 'scaleX(-1)' : '';
          b.body.classList.toggle('scared', b.scared > 0);
        }
        if (b.tilt) b.tilt.style.transform = `rotate(${b.facingRight ? -tilt : tilt}deg)`;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);

    return () => {
      cancelAnimationFrame(raf);
      offCrumbs();
      clearTimeout(clearTouch);
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerdown', onMove);
      document.removeEventListener('mouseout', onLeave);
    };
  }, [count]);

  return (
    <div className="flock" aria-hidden="true">
      {birds.current.map((b, i) => (
        <div
          key={i}
          className="flyer"
          ref={(el) => {
            b.el = el;
          }}
          style={{ transform: `translate3d(${b.x}px, ${b.y}px, 0)`, ['--flap-delay' as string]: `${i * -0.37}s` }}
        >
          <div
            className="flyer-body"
            ref={(el) => {
              b.body = el;
            }}
          >
            <div
              className="flyer-tilt"
              ref={(el) => {
                b.tilt = el;
              }}
            >
              <FlockBird asset={assets[i] ?? null} />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
