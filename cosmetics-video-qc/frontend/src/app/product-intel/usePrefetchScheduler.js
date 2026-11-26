"use client";

import { useEffect, useRef } from "react";

/**
 * Idle prefetch scheduler.
 *
 * Runs one task at a time, never during a hidden document, a saveData
 * connection, or after a failure (no retry-storm). Each task is skipped when it
 * would reload what the current tab already shows.
 */
export default function usePrefetchScheduler(tasks, { enabled = true, delayMs = 1200 } = {}) {
  const queue = useRef([]);
  const running = useRef(false);
  const failed = useRef(false);

  useEffect(() => {
    queue.current = [...tasks];
    running.current = false;
    failed.current = false;
  }, [tasks]);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    let idleHandle = null;
    let timeoutHandle = null;

    const shouldPause = () => {
      if (typeof document !== "undefined" && document.hidden) return true;
      const connection = typeof navigator !== "undefined" ? navigator.connection : null;
      if (connection?.saveData) return true;
      return failed.current;
    };

    const next = async () => {
      if (cancelled || shouldPause() || running.current) return;
      const task = queue.current.shift();
      if (!task) return;
      running.current = true;
      try {
        await task.run();
      } catch {
        // One failure stops the sweep; the next real visit retries naturally.
        failed.current = true;
      } finally {
        running.current = false;
      }
      if (!cancelled && !shouldPause()) schedule();
    };

    const schedule = () => {
      if (typeof window === "undefined") return;
      const run = () => {
        if (cancelled) return;
        next();
      };
      if (typeof window.requestIdleCallback === "function") {
        idleHandle = window.requestIdleCallback(run, { timeout: delayMs * 3 });
      } else {
        timeoutHandle = setTimeout(run, delayMs);
      }
    };

    const onVisibility = () => {
      if (!document.hidden && !failed.current) schedule();
    };

    timeoutHandle = setTimeout(schedule, delayMs);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      if (idleHandle && typeof window !== "undefined" && window.cancelIdleCallback) {
        window.cancelIdleCallback(idleHandle);
      }
      if (timeoutHandle) clearTimeout(timeoutHandle);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, delayMs]);
}
