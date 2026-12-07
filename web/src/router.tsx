/** Tiny history router: enough for five routes, no dependency. */
import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react';

const listeners = new Set<() => void>();

/** Claim pages (/c/…): served with a policy of their own that allows Cloudflare Turnstile (lib/csp.ts). */
export function isClaimPath(path: string): boolean {
  return path.startsWith('/c/');
}

/**
 * Whether moving from one path to another must load the page in full: onto
 * or off a claim page, so each page runs under its own policy. A page left
 * from a claim page (create, manage: where link secrets are read) runs
 * without any script the claim page loaded (Turnstile).
 */
export function needsFullLoad(from: string, to: string): boolean {
  return isClaimPath(from) !== isClaimPath(new URL(to, 'http://x').pathname);
}

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (needsFullLoad(location.pathname, to)) {
    if (opts.replace) location.replace(to);
    else location.assign(to);
    return;
  }
  if (opts.replace) history.replaceState(null, '', to);
  else history.pushState(null, '', to);
  window.scrollTo(0, 0);
  listeners.forEach((l) => l());
}

export function usePath(): string {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const update = () => setPath(location.pathname);
    listeners.add(update);
    window.addEventListener('popstate', update);
    return () => {
      listeners.delete(update);
      window.removeEventListener('popstate', update);
    };
  }, []);
  return path;
}

/** The query string ("?page=2"), updated on navigate() and back/forward like usePath(). */
export function useSearch(): string {
  const [search, setSearch] = useState(location.search);
  useEffect(() => {
    const update = () => setSearch(location.search);
    listeners.add(update);
    window.addEventListener('popstate', update);
    return () => {
      listeners.delete(update);
      window.removeEventListener('popstate', update);
    };
  }, []);
  return search;
}

/** Matches "/campaigns/:id" style patterns. */
export function match(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split('/');
  const s = path.replace(/\/+$/, '').split('/');
  if (p.length !== s.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i]!.startsWith(':')) {
      const v = safeDecode(s[i]!);
      if (v === null) return null; // malformed percent-encoding: no route matches
      out[p[i]!.slice(1)] = v;
    }
    else if (p[i] !== s[i]) return null;
  }
  return out;
}

const MAX_UINT64 = (1n << 64n) - 1n;

/**
 * A campaign id as the app's URLs carry it: the realm's uint64 in plain
 * decimal, without sign, spaces or leading zeros. Anything else ("0x1",
 * " 1", "+1", "01") is null, so link URLs, storage keys and realm calls only
 * ever see one spelling of an id.
 */
export function campaignId(raw: string): string | null {
  return /^[1-9]\d{0,19}$/.test(raw) && BigInt(raw) <= MAX_UINT64 ? raw : null;
}

function safeDecode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

export function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return (
    <a
      href={href}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(e);
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0 || rest.target) return;
        e.preventDefault();
        navigate(href);
      }}
      {...rest}
    />
  );
}
