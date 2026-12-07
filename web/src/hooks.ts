import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { describeError } from './lib/errors';
import { per1000, readGasPrice } from './lib/fee';
import type { CooEvent } from './lib/keeper';
import { parseRelayStatus, relayView, type OwnRelayCheck, type RelayStatus, type RelayView } from './lib/relay';
import { coo, keeper, rpc } from './services';

export interface Async<T> {
  data: T | undefined;
  error: string;
  loading: boolean;
  reload(): void;
}

/** Runs fn on mount and whenever deps change; reload() re-runs it. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): Async<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps);
  useEffect(() => {
    let live = true;
    setLoading(true);
    run()
      .then((d) => live && (setData(d), setError('')))
      .catch((e) => live && setError(describeError(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [run, tick]);
  return { data, error, loading, reload: () => setTick((t) => t + 1) };
}

export interface LiveEvents {
  /** Events indexed by the keeper for this campaign (recent history + live). */
  events: CooEvent[];
  connected: boolean;
}

/**
 * Follows a campaign's realm events through the keeper (GET backlog, then
 * Server-Sent Events). onLive fires only for events that arrive after the
 * page loaded, so old claims do not pop up as notifications.
 */
export function useCampaignEvents(id: string, onLive: (e: CooEvent) => void): LiveEvents {
  const [events, setEvents] = useState<CooEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const cb = useRef(onLive);
  cb.current = onLive;

  useEffect(() => {
    let es: EventSource | null = null;
    let live = true;
    void (async () => {
      let last = 0;
      try {
        const info = await keeper.info();
        if (!info.features?.events) return;
        // Pages until a short one; a page that does not move past `last`
        // (a misbehaving keeper) ends the backlog instead of looping.
        for (let pages = 0; pages < 1000; pages++) {
          const page = await keeper.events(id, last, 100);
          if (!live) return;
          const fresh = page.events.filter((e) => typeof e.seq === 'number' && e.seq > last);
          if (fresh.length) {
            last = fresh[fresh.length - 1]!.seq;
            setEvents((prev) => [...prev, ...fresh]);
          }
          if (page.events.length < 100 || fresh.length === 0) break;
        }
      } catch {
        return; // keeper down: the dashboard still works from chain reads
      }
      if (!live) return;
      es = new EventSource(keeper.streamUrl(id, last));
      es.onopen = () => setConnected(true);
      es.onerror = () => setConnected(false);
      es.onmessage = (m) => {
        let e: CooEvent;
        try {
          e = JSON.parse(m.data as string) as CooEvent;
        } catch {
          return; // not an event: skip it
        }
        if (!e || typeof e.seq !== 'number') return;
        setEvents((prev) => (prev.some((p) => p.seq === e.seq) ? prev : [...prev, e]));
        cb.current(e);
      };
    })();
    return () => {
      live = false;
      es?.close();
    };
  }, [id]);
  return { events, connected };
}

/**
 * Counts new blocks while the tab is visible (polling the node): each change
 * is one heartbeat for the live dot. Null until the first read.
 */
export function useBlockBeat(everyMs = 2000): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => {
      if (document.visibilityState !== 'visible') return;
      rpc.latestHeight().then(
        (h) => live && h > 0 && setHeight((prev) => (prev === h ? prev : h)),
        () => {},
      );
    };
    read();
    const id = setInterval(read, everyMs);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [everyMs]);
  return height;
}

/** How often a page waiting on the keeper checks its relay status again. */
export const RELAY_POLL_MS = 10_000;

export interface RelayWatch {
  /** null when there is no keeper to check. */
  view: RelayView | null;
  /** Checks again now (e.g. after the keeper refused a claim). */
  refresh(): void;
}

/**
 * Whether the keeper at keeperAddr relays claims (lib/relay.ts): its own
 * status (initial: the "relay" of its /v1/config, then GET /v1/status),
 * with the web's own checks of its keeper role (IsKeeper) and of the
 * chain's gas price against its limit. With poll, it checks again every
 * RELAY_POLL_MS while the tab is visible.
 */
export function useRelayStatus(keeperAddr: string | null, initial: unknown, poll: boolean): RelayWatch {
  const [status, setStatus] = useState<RelayStatus | null>(() => parseRelayStatus(initial));
  // The web's own checks, and the keeper they were made for.
  const [own, setOwn] = useState<OwnRelayCheck & { of: string }>({ of: '', keeperRole: null, gasPrice: null });
  const [tick, setTick] = useState(0);
  useEffect(() => setStatus(parseRelayStatus(initial)), [initial]);
  useEffect(() => {
    if (!keeperAddr) return;
    let live = true;
    const check = async (first: boolean) => {
      if (!first && document.visibilityState !== 'visible') return;
      const [st, role, gp] = await Promise.allSettled([keeper.status(), coo.isKeeper(keeperAddr), readGasPrice(rpc)]);
      if (!live) return;
      // An unreachable keeper keeps the last status it gave; one without /v1/status gives none.
      if (st.status === 'fulfilled') setStatus(st.value);
      const price = gp.status === 'fulfilled' ? gp.value : null;
      setOwn({
        of: keeperAddr,
        keeperRole: role.status === 'fulfilled' ? role.value : null,
        gasPrice: price && price.denom === 'ugnot' ? per1000(price) : null,
      });
    };
    void check(true);
    if (!poll) {
      return () => {
        live = false;
      };
    }
    const id = setInterval(() => void check(false), RELAY_POLL_MS);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [keeperAddr, poll, tick]);
  const view = useMemo(
    () => (keeperAddr ? relayView(status, own.of === keeperAddr ? own : { keeperRole: null, gasPrice: null }) : null),
    [keeperAddr, status, own],
  );
  return { view, refresh: () => setTick((n) => n + 1) };
}
