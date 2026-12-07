/**
 * Light or dark. Follows the system until the header toggle picks one; the
 * choice is kept in localStorage ('coo:theme'). public/theme.js applies the
 * same rule before the first paint; this module keeps it current.
 */
import { useSyncExternalStore } from 'react';

import { localStore } from './storage';

export type Theme = 'light' | 'dark';

const KEY = 'coo:theme';
const COLORS: Record<Theme, string> = { light: '#f6f1e7', dark: '#16181e' };
const listeners = new Set<() => void>();

function saved(): Theme | null {
  const v = localStore.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : null;
}

function system(): Theme {
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

let theme: Theme = typeof window === 'undefined' ? 'light' : (saved() ?? system());

function apply(): void {
  document.documentElement.dataset.theme = theme;
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', COLORS[theme]));
  listeners.forEach((fn) => fn());
}

if (typeof window !== 'undefined') {
  apply();
  // No saved choice: follow the system when it switches (e.g. at sunset).
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (saved()) return;
    theme = system();
    apply();
  });
}

export function setTheme(next: Theme): void {
  theme = next;
  // Storage blocked: this page only.
  localStore.setItem(KEY, next);
  apply();
}

export function useTheme(): Theme {
  return useSyncExternalStore(
    (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    () => theme,
    () => 'light',
  );
}
