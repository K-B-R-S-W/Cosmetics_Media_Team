"use client";

import { useEffect, useRef, useState } from "react";

import { getVersion } from "./api.js";
import { invalidate } from "./cache.js";

const POLL_MS = 60_000;

/**
 * Poll the cheap version endpoint while the tab is visible. When the token
 * changes, the whole Product Intel cache is invalidated once, so every tab
 * reloads from real data on next view; nothing polls while hidden.
 */
export default function useDataVersion({ enabled = true } = {}) {
  const [version, setVersion] = useState(null);
  const [checkedAt, setCheckedAt] = useState(null);
  const lastVersion = useRef(null);
  const failures = useRef(0);

  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    let timer = null;

    const poll = async () => {
      if (typeof document !== "undefined" && document.hidden) {
        timer = setTimeout(poll, POLL_MS);
        return;
      }
      try {
        const result = await getVersion();
        if (!active) return;
        failures.current = 0;
        setCheckedAt(Date.now());
        if (lastVersion.current !== null && result.version !== lastVersion.current) {
          invalidate();
        }
        lastVersion.current = result.version;
        setVersion(result.version);
        timer = setTimeout(poll, POLL_MS);
      } catch {
        if (!active) return;
        // Back off on failure instead of retry-storming.
        failures.current = Math.min(failures.current + 1, 5);
        timer = setTimeout(poll, POLL_MS * failures.current);
      }
    };

    poll();
    const onVisible = () => {
      if (!document.hidden) {
        if (timer) clearTimeout(timer);
        poll();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);

  return { version, checkedAt };
}
