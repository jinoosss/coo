/**
 * Opt-in senses for a delivered gift: a short vibration (Android) and a soft
 * "coo-coo" synthesised with Web Audio (no audio file). The sound is off
 * until the user turns it on; the choice is kept in localStorage.
 */
import { useSyncExternalStore } from 'react';

import { localStore } from './storage';

const KEY = 'coo:sound';
const listeners = new Set<() => void>();

function read(): boolean {
  return localStore.getItem(KEY) === 'on';
}

let soundOn = typeof window === 'undefined' ? false : read();

export function setSoundOn(on: boolean): void {
  soundOn = on;
  // Storage blocked: on for this page only.
  localStore.setItem(KEY, on ? 'on' : 'off');
  listeners.forEach((fn) => fn());
  if (on) coo(); // a sample, so the user hears what they turned on
}

export function useSoundOn(): boolean {
  return useSyncExternalStore(
    (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    () => soundOn,
    () => false,
  );
}

/** Two falling notes, like a pigeon's coo. */
function coo(): void {
  const Ctx = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
  if (!Ctx) return;
  try {
    const ctx = new Ctx();
    const at = ctx.currentTime;
    for (const [start, from, to] of [
      [0, 430, 340],
      [0.32, 400, 300],
    ] as const) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(from, at + start);
      osc.frequency.exponentialRampToValueAtTime(to, at + start + 0.26);
      gain.gain.setValueAtTime(0.0001, at + start);
      gain.gain.exponentialRampToValueAtTime(0.18, at + start + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + start + 0.28);
      osc.connect(gain).connect(ctx.destination);
      osc.start(at + start);
      osc.stop(at + start + 0.3);
    }
    setTimeout(() => void ctx.close(), 900);
  } catch {
    // audio blocked: stay quiet
  }
}

/** A gift arrived: vibrate where supported, coo when the sound is on. */
export function celebrate(): void {
  try {
    navigator.vibrate?.([30, 40, 70]);
  } catch {
    // not allowed here
  }
  if (soundOn) coo();
}
