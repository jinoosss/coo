/**
 * The link secret of a claim page. It arrives in the #k= fragment, is moved
 * to sessionStorage (coo:claim:<id>) and stripped from the address bar, and
 * is forgotten once the link can no longer be claimed.
 */
import { parseLinkFragment, type Campaign, type LinkState } from './coo';
import { sessionStore } from './storage';

export const claimSecretKey = (id: string) => `coo:claim:${id}`;

/**
 * Reads the link secret from the #k= fragment once, moves it to
 * sessionStorage and strips it from the address bar and from this tab's
 * history entry (replaceState). A reload in the same tab still finds it;
 * closing the tab forgets it. The browser may already have saved the full
 * URL, fragment included, in its global history (and synced it to other
 * devices) before this runs: that copy cannot be removed from here.
 * restored is the link fragment an Adena app request kept (its answer opens
 * the page in a new tab, without the fragment).
 */
export function takeLinkSecret(id: string, restored?: string): string | null {
  const key = claimSecretKey(id);
  const fromUrl = parseLinkFragment(location.hash);
  if (fromUrl) {
    // Storage blocked: the secret only lives in this page.
    sessionStore.setItem(key, `#k=${fromUrl}`);
    history.replaceState(history.state, '', location.pathname + location.search);
    return fromUrl;
  }
  const kept = sessionStore.getItem(key);
  if (kept) return parseLinkFragment(kept);
  const back = restored ? parseLinkFragment(restored) : null;
  if (back) sessionStore.setItem(key, `#k=${back}`);
  return back;
}

/** Forgets the kept secret of campaign id's claim page (the page itself keeps it in memory). */
export function forgetLinkSecret(id: string): void {
  sessionStore.removeItem(claimSecretKey(id));
}

/**
 * Whether a link can no longer be claimed, so its secret need not be kept:
 * claimed here (done), revoked, a single-use link claimed by anyone, a
 * shared QR with every claim taken, or a closed campaign.
 */
export function linkSpent(s: {
  done: boolean;
  campaign: Pick<Campaign, 'mode' | 'status' | 'claimed' | 'maxClaims'> | null;
  link: Pick<LinkState, 'claimed' | 'revoked'> | null;
}): boolean {
  if (s.done) return true;
  if (!s.campaign) return false;
  if (s.campaign.status === 'closed') return true;
  if (s.campaign.mode === 'shared') return s.campaign.claimed >= s.campaign.maxClaims || !!s.link?.revoked;
  return !!s.link && (s.link.claimed || s.link.revoked);
}
