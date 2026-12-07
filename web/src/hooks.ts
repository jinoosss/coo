import { useCallback, useEffect, useRef, useState } from 'react';

import { describeError } from './lib/errors';
import type { CooEvent } from './lib/keeper';
import { keeper, rpc } from './services';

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
