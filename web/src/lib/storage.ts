/**
 * localStorage and sessionStorage that never throw. A browser can block
 * storage (Safari private mode, cookies off, a sandboxed frame): then even
 * reading `window.localStorage` throws, and a write can fail on quota. Reads
 * answer null, writes report false and the page goes on without them.
 */
export interface SafeStorage {
  getItem(key: string): string | null;
  /** False when the value could not be stored. */
  setItem(key: string, value: string): boolean;
  removeItem(key: string): void;
  /** Every key (for clean-ups); empty when storage is blocked. */
  keys(): string[];
}

function safe(area: () => Storage): SafeStorage {
  return {
    getItem(key) {
      try {
        return area().getItem(key);
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      try {
        area().setItem(key, value);
        return true;
      } catch {
        return false;
      }
    },
    removeItem(key) {
      try {
        area().removeItem(key);
      } catch {
        // blocked: nothing was stored either
      }
    },
    keys() {
      try {
        const s = area();
        const out: string[] = [];
        for (let i = 0; i < s.length; i++) {
          const k = s.key(i);
          if (k !== null) out.push(k);
        }
        return out;
      } catch {
        return [];
      }
    },
  };
}

/** Kept across visits (the global is read on each call, so tests can stub it). */
export const localStore = safe(() => localStorage);
/** Kept while the tab is open. */
export const sessionStore = safe(() => sessionStorage);
