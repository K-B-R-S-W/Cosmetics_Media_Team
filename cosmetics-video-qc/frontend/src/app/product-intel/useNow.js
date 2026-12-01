"use client";

import { useEffect, useState } from "react";

/**
 * One ticking clock for a surface that shows a countdown.
 *
 * The Scan popup uses this ONCE and passes `now` down to every row, so a list
 * of 17 stores does not create 17 intervals.
 */
export default function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
