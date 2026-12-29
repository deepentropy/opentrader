/*
 * promise-cache — one request per key, shared by everyone who asks.
 *
 * Why: the same steps were written per file: give the request still running
 * to the next caller, keep its answer (for the run, or for a while), and
 * forget a request that failed so that the next call asks again.
 */

export type PromiseCacheOptions = {
  /** How long an answer is kept, counted from when it was asked (ms). None: for the run. */
  ttl?: number;
  /** The most entries kept: over it, the one asked first leaves. */
  max?: number;
};

export type PromiseCache<V> = {
  /** The request kept for `key`, else `load()`'s, kept from now on. */
  get: (key: string, load: () => Promise<V>) => Promise<V>;
  /** Forget `key`: the next call asks again (a request still running goes on for those who have it). */
  delete: (key: string) => void;
  /** The keys kept. */
  keys: () => string[];
};

export function promiseCache<V>(opts: PromiseCacheOptions = {}): PromiseCache<V> {
  const kept = new Map<string, { at: number; p: Promise<V> }>();
  const { ttl, max } = opts;
  return {
    get(key, load) {
      const now = Date.now();
      const hit = kept.get(key);
      if (hit && (ttl === undefined || now - hit.at < ttl)) return hit.p;
      // The answers too old to be given again are dropped, so that the keys asked once do not pile up.
      if (ttl !== undefined) for (const [k, e] of kept) if (now - e.at >= ttl) kept.delete(k);
      const entry = { at: now, p: load() };
      // Asked again: it is the newest (the map keeps the order of asking).
      kept.delete(key);
      kept.set(key, entry);
      if (max !== undefined && kept.size > max) kept.delete(kept.keys().next().value as string);
      // A failed request is not kept; one replaced since (forgotten and asked again) leaves the new one in place.
      entry.p.catch(() => {
        if (kept.get(key) === entry) kept.delete(key);
      });
      return entry.p;
    },
    delete: (key) => void kept.delete(key),
    keys: () => [...kept.keys()],
  };
}
