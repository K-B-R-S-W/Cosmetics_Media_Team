"use client";

import { useEffect } from "react";
import { useAccess } from "./AccessContext";
import {
  INPUT_WRITE_EVERY_MS,
  LAST_BEAT_KEY,
  LAST_INPUT_KEY,
  TICK_MS,
  shouldBeat,
} from "@/lib/activityBeat";

const INPUT_EVENTS = ["pointermove", "pointerdown", "keydown", "wheel", "scroll", "touchstart"];

function readTime(key) {
  try {
    const value = window.localStorage.getItem(key);
    return value === null ? NaN : Number(value);
  } catch {
    return NaN;
  }
}

function writeTime(key, value) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Private mode or storage disabled: this tab simply does not report time.
  }
}

/** Reports time on site for the owner's Time report. Renders nothing. */
export default function ActivityHeartbeat() {
  const access = useAccess();
  const enabled = Boolean(access) && !access.owner;

  useEffect(() => {
    if (!enabled) return undefined;

    const tick = () => {
      const now = Date.now();
      if (!shouldBeat({ now, lastInput: readTime(LAST_INPUT_KEY), lastBeat: readTime(LAST_BEAT_KEY) })) return;
      // Claimed before the request, so the other open tabs skip this minute.
      writeTime(LAST_BEAT_KEY, now);
      fetch("/api/activity/heartbeat", { method: "POST", keepalive: true }).catch(() => {});
    };

    let lastWrite = 0;
    const onInput = () => {
      const now = Date.now();
      if (now - lastWrite < INPUT_WRITE_EVERY_MS) return;
      lastWrite = now;
      writeTime(LAST_INPUT_KEY, now);
      tick();
    };

    // Opening the site is itself activity, but a tab restored in the background is not.
    if (document.visibilityState === "visible") onInput();
    INPUT_EVENTS.forEach((name) => window.addEventListener(name, onInput, { passive: true, capture: true }));
    const timer = setInterval(tick, TICK_MS);
    return () => {
      clearInterval(timer);
      INPUT_EVENTS.forEach((name) => window.removeEventListener(name, onInput, { capture: true }));
    };
  }, [enabled]);

  return null;
}
