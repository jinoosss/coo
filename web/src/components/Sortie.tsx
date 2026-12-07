import { useEffect, useState, type CSSProperties } from 'react';

import { Pigeon } from './Pigeon';

/**
 * One-shot pigeon effects, drawn in a fixed layer above the page:
 *
 * - fly(from, n): n pigeons take off from an element (links registered, a link copied)
 * - cross(): one pigeon crosses the screen (someone just claimed)
 * - crumbs(x, y): crumbs fall where the user long-pressed; the flock comes to eat
 *
 * Decorative only (aria-hidden, no pointer events), transform/opacity
 * animations, and nothing at all when the user prefers reduced motion.
 */

type Item =
  | { id: number; kind: 'bird'; x: number; y: number; dx: number; dy: number; delay: number; size: number }
  | { id: number; kind: 'cross'; y: number; ltr: boolean }
  | { id: number; kind: 'crumb'; x: number; y: number; dx: number; delay: number };

const MAX_BIRDS = 12;
const listeners = new Set<(items: Item[]) => void>();
let nextId = 1;

export function reducedMotion(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function emit(items: Item[]) {
  if (reducedMotion() || items.length === 0) return;
  listeners.forEach((fn) => fn(items));
}

/** n pigeons (at most 12) take off from the element, fanning out upward. */
export function fly(from: Element | null | undefined, n = 1): void {
  if (!from) return;
  const r = from.getBoundingClientRect();
  const count = Math.min(MAX_BIRDS, Math.max(1, n));
  emit(
    Array.from({ length: count }, (_, i) => {
      const spread = count === 1 ? 0 : (i / (count - 1) - 0.5) * 2; // -1 … 1
      return {
        id: nextId++,
        kind: 'bird' as const,
        x: r.left + r.width / 2 - 14 + spread * Math.min(r.width / 2, 80),
        y: r.top + r.height / 2 - 14,
        dx: spread * 260 + (Math.random() - 0.5) * 120,
        dy: -(innerHeight * 0.6 + Math.random() * innerHeight * 0.3),
        delay: i * 70 + Math.random() * 60,
        size: 30,
      };
    }),
  );
}

/** One pigeon crosses the upper part of the screen. */
export function cross(): void {
  emit([{ id: nextId++, kind: 'cross', y: 70 + Math.random() * Math.max(40, innerHeight * 0.3), ltr: Math.random() < 0.5 }]);
}

type FoodListener = (x: number, y: number) => void;
const foodListeners = new Set<FoodListener>();

/** The flock (components/Flock.tsx) listens for crumbs. */
export function onCrumbs(fn: FoodListener): () => void {
  foodListeners.add(fn);
  return () => foodListeners.delete(fn);
}

/** Crumbs fall around (x, y) in viewport pixels, and the flock is told. */
export function crumbs(x: number, y: number): void {
  if (reducedMotion()) return;
  emit(Array.from({ length: 9 }, (_, i) => ({ id: nextId++, kind: 'crumb' as const, x: x + (Math.random() - 0.5) * 40, y: y - 30, dx: (Math.random() - 0.5) * 60, delay: i * 25 })));
  foodListeners.forEach((fn) => fn(x, y));
}

const LIFETIME: Record<Item['kind'], number> = { bird: 2600, cross: 4200, crumb: 6000 };

export function SortieLayer() {
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    const add = (more: Item[]) => {
      setItems((now) => [...now, ...more]);
      for (const it of more) {
        const ms = LIFETIME[it.kind] + ('delay' in it ? it.delay : 0);
        setTimeout(() => setItems((now) => now.filter((x) => x.id !== it.id)), ms);
      }
    };
    listeners.add(add);
    return () => {
      listeners.delete(add);
    };
  }, []);
  useLongPressFeeding();
  if (items.length === 0) return null;
  return (
    <div className="sortie" aria-hidden="true">
      {items.map((it) => {
        if (it.kind === 'bird') {
          const style = { left: it.x, top: it.y, '--dx': `${it.dx}px`, '--dy': `${it.dy}px`, animationDelay: `${it.delay}ms` } as CSSProperties;
          return (
            <div key={it.id} className={`sortie-bird ${it.dx > 0 ? 'to-right' : ''}`} style={style}>
              <Pigeon size={it.size} flying />
            </div>
          );
        }
        if (it.kind === 'cross') {
          return (
            <div key={it.id} className={`sortie-cross ${it.ltr ? 'ltr' : 'rtl'}`} style={{ top: it.y }}>
              <Pigeon size={44} flying />
            </div>
          );
        }
        const style = { left: it.x, top: it.y, '--dx': `${it.dx}px`, animationDelay: `${it.delay}ms` } as CSSProperties;
        return <span key={it.id} className="crumb" style={style} />;
      })}
    </div>
  );
}

const LONG_PRESS_MS = 650;
const INTERACTIVE = 'a,button,input,textarea,select,label,summary,details,table,canvas,svg,img,code,pre,p,h1,h2,h3,li,dt,dd,.card,.menu,.bubble,[role],[contenteditable]';

/** Long press on an empty spot drops crumbs there. */
function useLongPressFeeding() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let start: { x: number; y: number } | null = null;
    const cancel = () => {
      clearTimeout(timer);
      start = null;
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !(e.target instanceof Element) || e.target.closest(INTERACTIVE)) return;
      start = { x: e.clientX, y: e.clientY };
      const at = start;
      timer = setTimeout(() => {
        crumbs(at.x, at.y);
        start = null;
      }, LONG_PRESS_MS);
    };
    const move = (e: PointerEvent) => {
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel();
    };
    addEventListener('pointerdown', down, { passive: true });
    addEventListener('pointermove', move, { passive: true });
    addEventListener('pointerup', cancel, { passive: true });
    addEventListener('pointercancel', cancel, { passive: true });
    return () => {
      cancel();
      removeEventListener('pointerdown', down);
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', cancel);
      removeEventListener('pointercancel', cancel);
    };
  }, []);
}
