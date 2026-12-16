import { PLATFORM_LABELS } from "./constants.js";

/**
 * STEP 4: the Trends scan banner, from real rows only.
 *
 * The page used to print the API's raw "A scan is already running" sentence. It
 * now shows the live scan's actual state, like the Product Intel banner:
 *
 *   running      the trend_runs row is running (the worker adopted it)
 *   starting     a queued row and the wake was accepted
 *   not_started  a queued row and the wake is off or failed - with its reason
 *   queued       a queued row and no wake result (e.g. after a page reload)
 *   null         nothing is queued or running
 *
 * "Nothing is lost" belongs to the not-started case only: that is the one state
 * where the scan would wait indefinitely without a person starting a worker.
 */
export function trendScanBanner({ active = null, wake = null } = {}) {
  if (!active) return null;

  if (String(active.status || "") === "running") {
    return {
      state: "running",
      tone: "ok",
      title: "Running",
      text: PLATFORM_LABELS[active.platform]
        ? `The worker is scanning ${PLATFORM_LABELS[active.platform]}. New reels appear as soon as it finishes.`
        : "The worker is scanning. New reels appear as soon as it finishes.",
    };
  }

  const wakeBlocked =
    wake
    && (
      wake.enabled === false
      || wake.reason === "disabled"
      || wake.reason === "failed"
      || wake.reason === "wake_limit_reached"
    );
  if (wakeBlocked) {
    return {
      state: "not_started",
      tone: "warn",
      title: "Queued - worker not started",
      text: `${wake.message || "The worker did not start."} Nothing is lost: the scan stays queued until a worker starts.`,
    };
  }

  if (wake && (wake.started || wake.already_running)) {
    return {
      state: "starting",
      tone: "info",
      title: "Starting worker",
      text: "The worker start was requested. The scan begins as soon as it picks it up.",
    };
  }

  return {
    state: "queued",
    tone: "info",
    title: "Queued",
    text: "Waiting for a worker to pick the scan up.",
  };
}
