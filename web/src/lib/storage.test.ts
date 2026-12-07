import { afterEach, describe, expect, it, vi } from 'vitest';

import { localStore, sessionStore } from './storage';

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}

describe('safe storage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads and writes the browser storage', () => {
    vi.stubGlobal('localStorage', memory());
    vi.stubGlobal('sessionStorage', memory());
    expect(localStore.setItem('a', '1')).toBe(true);
    expect(localStore.getItem('a')).toBe('1');
    expect(sessionStore.getItem('a')).toBeNull();
    expect(localStore.keys()).toEqual(['a']);
    localStore.removeItem('a');
    expect(localStore.getItem('a')).toBeNull();
  });

  it('carries on when storage is blocked', () => {
    // Blocked storage throws on access to the global itself.
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    try {
      expect(localStore.getItem('a')).toBeNull();
      expect(localStore.setItem('a', '1')).toBe(false);
      expect(() => localStore.removeItem('a')).not.toThrow();
      expect(localStore.keys()).toEqual([]);
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});
