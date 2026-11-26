// Product Intel client cache.
//
// Stale-while-revalidate: a cached entry renders immediately, and a background
// request refreshes it. In-flight requests are shared, a newer request for the
// same key aborts the older one, and the cache is bounded so a long session
// cannot grow without limit.
//
// No dependency: this is the whole cache, about 150 lines.

const MAX_ENTRIES = 20;
const DEFAULT_TTL_MS = 60_000;

/** key -> { data, at, error, promise, controller, version } */
const entries = new Map();
let listeners = new Set();

function notify(key) {
  for (const listener of listeners) listener(key);
}

/** Subscribe to cache updates; returns an unsubscribe function. */
export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function entryOf(key) {
  return entries.get(key) || null;
}

export function ageOf(key, now = Date.now()) {
  const entry = entries.get(key);
  return entry ? now - entry.at : null;
}

function evictIfNeeded(protectedKey) {
  if (entries.size <= MAX_ENTRIES) return;
  // Oldest first, never the key currently being read.
  const candidates = [...entries.entries()]
    .filter(([key]) => key !== protectedKey)
    .sort((left, right) => left[1].at - right[1].at);
  while (entries.size > MAX_ENTRIES && candidates.length) {
    const [key] = candidates.shift();
    entries.delete(key);
  }
}

/**
 * Read through the cache.
 *
 * Returns `{ data, status }`:
 *   - `fresh`   cached and within ttl, no request
 *   - `stale`   cached and refreshing in the background
 *   - `miss`    no cache; `data` is the resolved value
 *
 * `background` requests never reject the caller when cached data exists.
 */
export async function cachedRequest(
  key,
  fetcher,
  { ttlMs = DEFAULT_TTL_MS, force = false, background = false } = {},
) {
  const now = Date.now();
  const entry = entries.get(key);
  const isFresh = entry && !force && now - entry.at < ttlMs;

  if (isFresh) {
    return { data: entry.data, status: "fresh", at: entry.at };
  }

  if (entry?.promise) {
    if (background && entry.data !== undefined) {
      return { data: entry.data, status: "stale", at: entry.at };
    }
    const data = await entry.promise;
    return { data, status: entry.data === undefined ? "miss" : "stale", at: entry.at };
  }

  const controller = new AbortController();
  const promise = (async () => {
    try {
      const data = await fetcher(controller.signal);
      entries.set(key, {
        data,
        at: Date.now(),
        error: null,
        promise: null,
        controller: null,
      });
      evictIfNeeded(key);
      notify(key);
      return data;
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      const current = entries.get(key);
      // Keep the last good data; record the failure beside it.
      entries.set(key, {
        data: current?.data,
        at: current?.at || 0,
        error,
        promise: null,
        controller: null,
      });
      notify(key);
      throw error;
    } finally {
      const current = entries.get(key);
      if (current && current.controller === controller) {
        current.promise = null;
        current.controller = null;
      }
    }
  })();

  if (entry?.controller) entry.controller.abort();
  entries.set(key, {
    data: entry?.data,
    at: entry?.at || 0,
    error: null,
    promise,
    controller,
  });

  if (background && entry?.data !== undefined) {
    // Serve stale immediately; the refresh lands through notify().
    promise.catch(() => {});
    return { data: entry.data, status: "stale", at: entry.at };
  }
  const data = await promise;
  return { data, status: entry?.data === undefined ? "miss" : "stale", at: entries.get(key)?.at };
}

/** Cancel the in-flight request for one key, if any. */
export function abortKey(key) {
  const entry = entries.get(key);
  entry?.controller?.abort();
  if (entry) {
    entries.set(key, { ...entry, promise: null, controller: null });
  }
}

/** Drop one key, one prefix, or everything (no arguments). */
export function invalidate(prefix) {
  if (!prefix) {
    entries.clear();
    notify(null);
    return;
  }
  for (const key of [...entries.keys()]) {
    if (key === prefix || key.startsWith(`${prefix}?`) || key.startsWith(prefix)) {
      entries.get(key)?.controller?.abort();
      entries.delete(key);
      notify(key);
    }
  }
}

export function cacheSize() {
  return entries.size;
}

export function resetCacheForTests() {
  entries.clear();
  listeners = new Set();
}
