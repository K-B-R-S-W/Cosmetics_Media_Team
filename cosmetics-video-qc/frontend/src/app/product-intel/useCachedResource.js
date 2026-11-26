"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { abortKey, entryOf, subscribe } from "@/lib/productIntel/cache.js";

/**
 * Back a tab by a cache key.
 *
 * - cached data paints immediately; the first paint only shows the skeleton
 *   when there is nothing to show;
 * - a background refresh updates `data` and `at` but never sets `loading`,
 *   so visible rows are not replaced by a spinner;
 * - changing the key aborts the previous request (the cache aborts it) and
 *   shows cached data for the new key if present.
 *
 * `loader` is a promise-returning function that already goes through the
 * cached API helpers.
 */
export default function useCachedResource(key, loader, { enabled = true, initial = null } = {}) {
  const [data, setData] = useState(() => entryOf(key)?.data ?? initial);
  const [at, setAt] = useState(() => entryOf(key)?.at ?? null);
  const [loading, setLoading] = useState(() => !(entryOf(key)?.data));
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(() => entryOf(key)?.error || null);
  const keyRef = useRef(key);
  keyRef.current = key;

  const run = useCallback(
    async ({ force = false } = {}) => {
      if (!enabled) return;
      const cached = entryOf(key);
      if (cached?.data !== undefined) {
        setData(cached.data);
        setAt(cached.at || null);
        setLoading(false);
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const result = await loader({ force, mode: cached?.data !== undefined ? "background" : "blocking" });
        if (keyRef.current !== key) return;
        const payload = result?.data ?? result;
        const stamp = result?.at ?? Date.now();
        setData(payload);
        setAt(stamp);
        setError(null);
      } catch (failure) {
        if (failure?.name === "AbortError") return;
        if (keyRef.current !== key) return;
        // A failed background refresh keeps the visible data.
        setError(entryOf(key)?.data !== undefined ? null : failure);
      } finally {
        if (keyRef.current === key) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    // `key` is the identity; loader is recreated per render by design.
    [key, enabled, loader],
  );

  useEffect(() => {
    const cached = entryOf(key);
    setData(cached?.data ?? initial);
    setAt(cached?.at ?? null);
    setError(cached?.error || null);
    setLoading(!cached?.data);
    run();
    // A changed key means changed filters: cancel the previous key's request so
    // its response cannot land after the new one.
    return () => {
      abortKey(key);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);

  useEffect(() => subscribe((changedKey) => {
    if (changedKey === null || changedKey === key) {
      const cached = entryOf(key);
      if (cached?.data !== undefined) {
        setData(cached.data);
        setAt(cached.at || null);
      }
    }
  }), [key]);

  return { data, at, loading, refreshing, error, reload: () => run({ force: true }) };
}
