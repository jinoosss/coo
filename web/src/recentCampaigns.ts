import { useAsync } from './hooks';
import type { Campaign } from './lib/coo';
import { coo } from './services';

/** Home shows this many of the newest campaigns, whatever their state; the flock has one bird each. */
export const RECENT_LIMIT = 6;
/** Reused for a few minutes across pages, so moving around the app does not refetch. */
const TTL_MS = 5 * 60_000;

let cached: { at: number; list: Promise<Campaign[]> } | null = null;

/** The newest RECENT_LIMIT campaigns (open or not), cached for a few minutes. */
export function recentCampaigns(): Promise<Campaign[]> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.list;
  const list = coo.recentCampaigns(RECENT_LIMIT);
  const entry = { at: Date.now(), list };
  cached = entry;
  // A failed fetch is retried next time instead of being served for minutes.
  list.catch(() => {
    if (cached === entry) cached = null;
  });
  return list;
}

export function useRecentCampaigns() {
  return useAsync(recentCampaigns, []);
}
